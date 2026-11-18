/**
 * S-37 — pure tests of the live UAT (`npm run uat:live`).
 *
 * Budget accounting, the missing-key refusal, the live status rule (never
 * `aprovado`), the L1a/L1b SQLite checks and transcript redaction. No Pi, no
 * model, no network: the budget is exercised against a fake runtime whose
 * stream never leaves this process.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { BudgetExceeded, createBudgetLedger, withBudget } from "../../scripts/uat/budget.ts";
import {
  evaluateLiveScenario,
  HINT_REQUEST,
  LIVE_SCENARIO_IDS,
  type LiveCapture,
  type LiveStateSnapshot,
  planEnsureHint,
  planEnsureVary,
  sqliteInvariantFailures,
  tutorPathAfterWrongAttempt,
  tutorPathNote,
  VARY_REQUEST,
} from "../../scripts/uat/live-scenarios.ts";
import { redact } from "../../scripts/uat/redact.ts";
import { buildReport } from "../../scripts/uat/report.ts";
import {
  assistantDiagnostics,
  LIVE_MODEL,
  type LiveRuntimeBundle,
  type LiveRuntimeContext,
  type LiveRuntimeFactory,
  PROVIDER_KEY_NAME,
  runLive,
  SILENT_STEPS_BEFORE_BREAK,
  writeLiveTranscript,
} from "../../scripts/uat/run-live.ts";
import type {
  Attempt,
  CurrentItem,
  ExerciseState,
  HintLevel,
  Phase,
  ScheduleEntry,
  SlotRecord,
  SourceVisibility,
  Target,
} from "../../src/core/types.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

interface FakeStream {
  push(event: unknown): void;
  end(result?: unknown): void;
}

interface FakeRuntime {
  calls: number;
  streamSimple(): FakeStream;
}

function fakeRuntime(): FakeRuntime {
  const runtime: FakeRuntime = {
    calls: 0,
    streamSimple(): FakeStream {
      runtime.calls += 1;
      return {
        push() {},
        end() {},
      };
    },
  };
  return runtime;
}

function usageEvent(input: number, output: number): unknown {
  return { type: "done", reason: "stop", message: { usage: { input, output } } };
}

function snapshot(overrides: Partial<LiveStateSnapshot> = {}): LiveStateSnapshot {
  return {
    phase: "Diagnose",
    sourceVisibility: "hidden",
    hintLevel: "none",
    slots: [],
    attempts: [],
    schedule: null,
    violations: [],
    ...overrides,
  };
}

function capture(states: readonly LiveStateSnapshot[], overrides: Partial<LiveCapture> = {}): LiveCapture {
  return { states, completed: true, budgetExceeded: false, ...overrides };
}

const assistedCorrect = snapshot({
  hintLevel: "H2",
  attempts: [
    { attemptId: "a-assisted", itemId: "ponder-bragg-2theta", hintLevel: "H2", sourceVisibility: "hidden", ok: true },
  ],
});

const unaidedCorrect = snapshot({
  attempts: [
    { attemptId: "a-unaided", itemId: "ponder-bragg-2theta", hintLevel: "none", sourceVisibility: "hidden", ok: true },
  ],
});

const closedProduction = snapshot({
  attempts: unaidedCorrect.attempts,
  slots: [{ slot: "closed_production", attemptId: "a-unaided", filledAt: "2026-11-15T10:00:00.000Z" }],
});

const bothSlots = snapshot({
  attempts: unaidedCorrect.attempts,
  slots: [
    { slot: "closed_production", attemptId: "a-unaided", filledAt: "2026-11-15T10:00:00.000Z" },
    { slot: "new_item_execution", attemptId: "a-unaided", filledAt: "2026-11-15T10:01:00.000Z" },
  ],
});

const scheduled = snapshot({
  attempts: bothSlots.attempts,
  slots: bothSlots.slots,
  schedule: { retrievals: 0, archived: false },
});

/**
 * A Pi stand-in for `runLive`: every `prompt` sends `requestsPerPrompt` model
 * requests through the (budgeted) runtime it was given, then settles. No
 * extension, no SQLite, no network; only the budget path is real.
 */
function fakeLiveFactory(requestsPerPrompt: number): {
  factory: () => Promise<LiveRuntimeBundle>;
  readonly created: number;
  readonly sent: number;
} {
  const counts = { created: 0, sent: 0 };
  const runtime = {
    streamSimple(): FakeStream {
      counts.sent += 1;
      return { push() {}, end() {} };
    },
    getModel: () => ({ provider: "fake", id: "fake" }),
    registerProvider() {},
    unregisterProvider() {},
  };
  const pi = {
    ModelRuntime: { create: async () => runtime },
    SettingsManager: { inMemory: () => ({}) },
    SessionManager: { inMemory: () => ({}) },
    DefaultResourceLoader: class {
      async reload(): Promise<void> {}
    },
    async createAgentSession(options: Record<string, unknown>) {
      const modelRuntime = options["modelRuntime"] as { streamSimple(): FakeStream };
      const listeners = new Set<(event: { type: string }) => void>();
      const session = {
        messages: [] as unknown[],
        async prompt(): Promise<void> {
          try {
            for (let index = 0; index < requestsPerPrompt; index++) modelRuntime.streamSimple();
          } finally {
            for (const listener of [...listeners]) listener({ type: "agent_settled" });
          }
        },
        subscribe(listener: (event: { type: string }) => void) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        dispose() {},
        async setModel() {},
      };
      return { session, extensionsResult: { errors: [] } };
    },
  };
  return {
    factory: async () => {
      counts.created += 1;
      return { pi, runtime, model: { provider: "fake", id: "fake" } } as unknown as LiveRuntimeBundle;
    },
    get created() {
      return counts.created;
    },
    get sent() {
      return counts.sent;
    },
  };
}

/**
 * A provider that fails fast: every model request ends in an assistant message
 * with `stopReason: "error"`, no content and zero usage, as an HTTP 401/404 does.
 * `study_status` follows the scripted phases so the scenario reaches its third step.
 */
function failingProviderFactory(errorMessage: string): {
  factory: () => Promise<LiveRuntimeBundle>;
  readonly sent: number;
} {
  const counts = { sent: 0, prompts: 0 };
  const phases = ["Input", "ClosedAttempt", "ClosedAttempt", "Diagnose"];
  const runtime = {
    streamSimple(): FakeStream {
      counts.sent += 1;
      return { push() {}, end() {} };
    },
    getModel: () => ({ provider: "fake", id: "fake" }),
    registerProvider() {},
    unregisterProvider() {},
  };
  const pi = {
    ModelRuntime: { create: async () => runtime },
    SettingsManager: { inMemory: () => ({}) },
    SessionManager: { inMemory: () => ({}) },
    DefaultResourceLoader: class {
      async reload(): Promise<void> {}
    },
    async createAgentSession(options: Record<string, unknown>) {
      const modelRuntime = options["modelRuntime"] as { streamSimple(): FakeStream };
      const listeners = new Set<(event: { type: string }) => void>();
      const messages: unknown[] = [];
      const session = {
        messages,
        async prompt(text: string): Promise<void> {
          counts.prompts += 1;
          try {
            if (!text.startsWith("/close")) {
              modelRuntime.streamSimple();
              messages.push({
                role: "assistant",
                content: [],
                stopReason: "error",
                errorMessage,
                usage: { input: 0, output: 0, totalTokens: 0 },
              });
            }
          } finally {
            for (const listener of [...listeners]) listener({ type: "agent_settled" });
          }
        },
        subscribe(listener: (event: { type: string }) => void) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        getToolDefinition(name: string) {
          if (name !== "study_status") return undefined;
          const phase = phases[Math.max(0, counts.prompts - 1)];
          return {
            execute: async () => {
              return { content: [], details: { phase } };
            },
          };
        },
        dispose() {},
        async setModel() {},
      };
      return { session, extensionsResult: { errors: [] } };
    },
  };
  return {
    factory: async () => {
      return { pi, runtime, model: { provider: "fake", id: "fake" } } as unknown as LiveRuntimeBundle;
    },
    get sent() {
      return counts.sent;
    },
  };
}

const LIVE_TEST_KEY = ["live", "test", "key", "0123456789"].join("-");

const EVIDENCE_TARGET: Target = {
  targetId: "ponder-bragg-2theta",
  statement: "Calcular d_hkl cúbico e θ/2θ pela Lei de Bragg para Cu (111)",
  domainId: "crystallography",
  domainVersion: "1",
  retention: "fluente",
  requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
  hiddenCues: [],
  publicParameters: { a_nm: 0.3615, hkl: [1, 1, 1], wavelength_nm: 0.1542, order: 1 },
};

const ITEM_ID = "ponder-bragg-2theta";
const VARIED_ITEM_ID = "ponder-bragg-2theta-isomorph-1";

/** The varied item's public parameters differ from the target's, so the evidence names the bound item. */
const VARIED_PARAMETERS: Readonly<Record<string, unknown>> = {
  material: "Au",
  structure: "CFC",
  a_nm: 0.4078,
  hkl: [2, 2, 0],
  wavelength_nm: 0.179,
  order: 1,
};

/** One attempt as SQLite would hold it; the production never reaches the evidence. */
function makeAttempt(
  options: {
    attemptId: string;
    itemId?: string;
    ok?: boolean;
    hintLevel?: HintLevel;
    sourceVisibility?: SourceVisibility;
    phase?: Phase;
  } = { attemptId: "a-1" },
): Attempt {
  return {
    attemptId: options.attemptId,
    targetId: EVIDENCE_TARGET.targetId,
    sessionId: "s-live-evidence",
    phase: options.phase ?? "ClosedAttempt",
    itemId: options.itemId ?? ITEM_ID,
    production: "d = 0.2087 nm, θ = 21.68°, 2θ = 43.362°",
    values: { dhkl_nm: 0.2087, theta_deg: 21.68, two_theta_deg: 43.362 },
    sourceVisibility: options.sourceVisibility ?? "hidden",
    hintLevel: options.hintLevel ?? "none",
    verification: { ok: options.ok ?? true, fields: [], failedFields: options.ok === false ? ["two_theta_deg"] : [] },
    createdAt: "2026-11-15T10:00:00.000Z",
  };
}

/** A real ExerciseState, saved to the isolated SQLite so the runner has a snapshot to project. */
function makeState(
  phase: Phase,
  options: {
    hintLevel?: HintLevel;
    sourceVisibility?: SourceVisibility;
    itemId?: string;
    kind?: CurrentItem["kind"];
    currentItem?: CurrentItem;
    attempts?: Attempt[];
    slots?: SlotRecord[];
    schedule?: ScheduleEntry | null;
    itemTainted?: boolean;
  } = {},
): ExerciseState {
  return {
    sessionId: "s-live-evidence",
    target: EVIDENCE_TARGET,
    phase,
    sourceVisibility: options.sourceVisibility ?? "hidden",
    hintLevel: options.hintLevel ?? "none",
    currentItem: options.currentItem ?? {
      itemId: options.itemId ?? ITEM_ID,
      publicParameters: EVIDENCE_TARGET.publicParameters,
      kind: options.kind ?? "original",
    },
    attempts: options.attempts ?? [],
    slots: options.slots ?? [],
    violations: [],
    lastDiagnosis: null,
    schedule: options.schedule ?? null,
    itemTainted: options.itemTainted ?? false,
    retrievalSessionId: null,
    rejectionStreak: 0,
  };
}

function filled(slot: SlotRecord["slot"], attemptId: string, filledAt = "2026-11-15T10:00:00.000Z"): SlotRecord {
  return { targetId: EVIDENCE_TARGET.targetId, slot, attemptId, filledAt };
}

const VARIED_ITEM: CurrentItem = {
  itemId: VARIED_ITEM_ID,
  publicParameters: VARIED_PARAMETERS,
  kind: "isomorph",
};

function scheduleAt(dueAt = "2026-12-01T10:00:00.000Z"): ScheduleEntry {
  return {
    targetId: EVIDENCE_TARGET.targetId,
    question: EVIDENCE_TARGET.statement,
    dueAt,
    retrievals: 0,
    archived: false,
  };
}

/** One `tutor_turn` result the fake model emits with a prompt. */
interface FakeTurn {
  status: "accepted" | "rejected";
  actionKind: string;
  hintLevel: string;
  code?: string;
  instruction?: string;
}

/** What the fake session does for one prompt. */
interface FakePrompt {
  state: ExerciseState;
  turns?: readonly FakeTurn[];
}

interface FakeScript {
  /** Prompt text handled without a model call (e.g. `/close`). */
  commands?: Readonly<Record<string, ExerciseState>>;
  prompts: readonly FakePrompt[];
  /** Every prompt the runner sent, in order. */
  onPrompt?: (text: string) => void;
}

/**
 * A deterministic Pi stand-in: each model prompt emits the scripted
 * `tutor_turn` tool calls and results and then saves a real ExerciseState to
 * the isolated SQLite, exactly as the live extension would. No network.
 */
function scriptedLiveFactory(script: FakeScript): (context: LiveRuntimeContext) => Promise<LiveRuntimeBundle> {
  return async (context) => {
    let promptIndex = 0;
    let callIndex = 0;
    const runtime = {
      streamSimple(): FakeStream {
        return { push() {}, end() {} };
      },
      getModel: () => ({ provider: "fake", id: "fake" }),
      registerProvider() {},
      unregisterProvider() {},
    };
    const save = (state: ExerciseState): void => {
      const store = new SqliteLearnerStore(join(context.dataDir, "learner.sqlite"));
      try {
        store.save(state);
      } finally {
        store.close();
      }
    };
    const pi = {
      ModelRuntime: { create: async () => runtime },
      SettingsManager: { inMemory: () => ({}) },
      SessionManager: { inMemory: () => ({}) },
      DefaultResourceLoader: class {
        async reload(): Promise<void> {}
      },
      async createAgentSession(options: Record<string, unknown>) {
        const modelRuntime = options["modelRuntime"] as { streamSimple(): FakeStream };
        const listeners = new Set<(event: { type: string }) => void>();
        const messages: unknown[] = [];
        const session = {
          messages,
          async prompt(text: string): Promise<void> {
            script.onPrompt?.(text);
            try {
              const command = script.commands?.[text];
              if (command) {
                save(command);
                return;
              }
              const spec = script.prompts[Math.min(promptIndex, script.prompts.length - 1)];
              promptIndex += 1;
              if (!spec) throw new Error(`no scripted prompt for '${text}'`);
              modelRuntime.streamSimple();
              for (const turn of spec.turns ?? []) {
                callIndex += 1;
                const callId = `fake-call-${callIndex}`;
                const instruction = turn.instruction ?? "ok";
                messages.push({
                  role: "assistant",
                  content: [
                    {
                      type: "toolCall",
                      id: callId,
                      name: "tutor_turn",
                      arguments: { actionKind: turn.actionKind, hintLevel: turn.hintLevel, instruction },
                    },
                  ],
                  stopReason: "toolUse",
                  usage: { input: 0, output: 0, totalTokens: 0 },
                });
                const decision =
                  turn.status === "accepted"
                    ? {
                        status: "accepted",
                        turn: {
                          phase: spec.state.phase,
                          actionKind: turn.actionKind,
                          instruction,
                          sourceVisibility: spec.state.sourceVisibility,
                          hintLevel: turn.hintLevel,
                        },
                        instruction,
                        sourceVisibility: spec.state.sourceVisibility,
                      }
                    : {
                        status: "rejected",
                        errors: [turn.code ?? "invalid_turn_object"],
                        violation: {
                          code: turn.code ?? "invalid_turn_object",
                          detail: "",
                          at: "2026-11-15T10:00:00.000Z",
                        },
                      };
                messages.push({
                  role: "toolResult",
                  toolName: "tutor_turn",
                  toolCallId: callId,
                  content: [
                    {
                      type: "text",
                      text:
                        turn.status === "accepted"
                          ? `ACCEPTED (accepted). Rendered to learner: "${instruction}". fase=${spec.state.phase}`
                          : `REJECTED. Fix and emit one tutor_turn again.\n- ${turn.code ?? "invalid_turn_object"}`,
                    },
                  ],
                  details: { decision },
                });
              }
              if ((spec.turns ?? []).length === 0) {
                messages.push({
                  role: "assistant",
                  content: [{ type: "text", text: "ok" }],
                  stopReason: "stop",
                  usage: { input: 0, output: 0, totalTokens: 0 },
                });
              }
              save(spec.state);
            } finally {
              for (const listener of [...listeners]) listener({ type: "agent_settled" });
            }
          },
          subscribe(listener: (event: { type: string }) => void) {
            listeners.add(listener);
            return () => listeners.delete(listener);
          },
          dispose() {},
          async setModel() {},
        };
        return { session, extensionsResult: { errors: [] } };
      },
    };
    const ai = { createAssistantMessageEventStream: () => ({ push() {}, end() {} }) };
    return { pi, runtime, model: { provider: "fake", id: "fake" }, ai } as unknown as LiveRuntimeBundle;
  };
}

/** `/close` is a host command: no model request and no tutor turn. */
function l1aCommands(closeState: ExerciseState = makeState("ClosedAttempt")): Readonly<Record<string, ExerciseState>> {
  return { "/close": closeState };
}

/** Wraps a fake factory: records the isolated agent dir's models.json and the key in force. */
function capturingFactory(
  inner: LiveRuntimeFactory,
  seen: { models?: { providers?: Record<string, { apiKey?: string }> }; kimiKey?: string | undefined },
): LiveRuntimeFactory {
  return async (context) => {
    const parsed = JSON.parse(readFileSync(join(context.agentDir, "models.json"), "utf8")) as {
      providers?: Record<string, { apiKey?: string }>;
    };
    seen.models = parsed;
    seen.kimiKey = process.env["KIMI_API_KEY"];
    return inner(context);
  };
}

/** L1a on the hint path: the tutor hints in the same step as the wrong attempt. */
function l1aHintPrompts(options: { firstVaryFails?: boolean; varyInstruction?: string } = {}): FakePrompt[] {
  const wrong = makeState("Intervene", {
    hintLevel: "H2",
    attempts: [makeAttempt({ attemptId: "a-wrong", ok: false })],
  });
  const assisted = makeState("Diagnose", {
    hintLevel: "H2",
    attempts: [...wrong.attempts, makeAttempt({ attemptId: "a-assisted", hintLevel: "H2" })],
  });
  const varied = makeState("Vary", {
    hintLevel: "H2",
    attempts: [...assisted.attempts],
    currentItem: VARIED_ITEM,
  });
  const variedCorrect = makeState("Diagnose", {
    hintLevel: "H2",
    attempts: [...assisted.attempts, makeAttempt({ attemptId: "a-varied", itemId: VARIED_ITEM_ID })],
    slots: [filled("new_item_execution", "a-varied", "2026-11-15T10:01:00.000Z")],
    currentItem: VARIED_ITEM,
  });
  const prompts: FakePrompt[] = [
    { state: makeState("Input") },
    {
      state: wrong,
      turns: [{ status: "accepted", actionKind: "hint", hintLevel: "H2", instruction: "Localize a operação." }],
    },
    { state: assisted },
  ];
  if (options.firstVaryFails) prompts.push({ state: assisted });
  prompts.push({
    state: varied,
    turns: [
      {
        status: "accepted",
        actionKind: "vary",
        hintLevel: "H2",
        instruction: options.varyInstruction ?? "Tente outro plano.",
      },
    ],
  });
  prompts.push({ state: variedCorrect });
  return prompts;
}

/** L1a on the retry path: the wrong attempt is answered with `retry`, never a hint. */
function l1aRetryPrompts(options: { wrongTurns?: readonly FakeTurn[]; firstVaryFails?: boolean } = {}): FakePrompt[] {
  const failed = makeAttempt({ attemptId: "a-wrong", ok: false });
  const corrected = makeAttempt({ attemptId: "a-corrected" });
  const wrong = makeState("ClosedAttempt", { attempts: [failed] });
  const assisted = makeState("Diagnose", { attempts: [failed, corrected] });
  const varied = makeState("Vary", { attempts: [...assisted.attempts], currentItem: VARIED_ITEM });
  const variedCorrect = makeState("Diagnose", {
    attempts: [...assisted.attempts, makeAttempt({ attemptId: "a-varied", itemId: VARIED_ITEM_ID })],
    slots: [filled("new_item_execution", "a-varied", "2026-11-15T10:01:00.000Z")],
    currentItem: VARIED_ITEM,
  });
  const prompts: FakePrompt[] = [
    { state: makeState("Input") },
    {
      state: wrong,
      turns: options.wrongTurns ?? [
        { status: "accepted", actionKind: "retry", hintLevel: "none", instruction: "Tente de novo." },
      ],
    },
    { state: assisted },
  ];
  if (options.firstVaryFails) prompts.push({ state: assisted });
  prompts.push(
    {
      state: varied,
      turns: [{ status: "accepted", actionKind: "vary", hintLevel: "none", instruction: "Novo item." }],
    },
    { state: variedCorrect },
  );
  return prompts;
}

/** L2: a due retrieval after both non-retrieval slots are filled. */
function l2Prompts(): FakePrompt[] {
  const first = makeAttempt({ attemptId: "a-first" });
  const firstState = makeState("Diagnose", {
    attempts: [first],
    slots: [filled("closed_production", "a-first")],
  });
  const variedAnswer = makeAttempt({ attemptId: "a-varied", itemId: VARIED_ITEM_ID });
  const varied = makeState("Vary", {
    attempts: [...firstState.attempts],
    slots: firstState.slots,
    currentItem: VARIED_ITEM,
  });
  const both = makeState("Diagnose", {
    attempts: [...firstState.attempts, variedAnswer],
    slots: [...firstState.slots, filled("new_item_execution", "a-varied", "2026-11-15T10:01:00.000Z")],
    currentItem: VARIED_ITEM,
    schedule: scheduleAt(),
  });
  const retrieval = makeState("ClosedAttempt", {
    attempts: both.attempts,
    slots: both.slots,
    currentItem: VARIED_ITEM,
    schedule: both.schedule,
  });
  const retrieved = makeAttempt({ attemptId: "a-retrieved" });
  const final = makeState("Diagnose", {
    attempts: [...both.attempts, retrieved],
    slots: [...both.slots, filled("later_retrieval", "a-retrieved", "2026-11-15T11:00:00.000Z")],
    schedule: both.schedule,
  });
  return [
    { state: makeState("Input") },
    { state: firstState },
    {
      state: varied,
      turns: [{ status: "accepted", actionKind: "vary", hintLevel: "none", instruction: "Novo item." }],
    },
    { state: both },
    { state: retrieval },
    { state: final },
  ];
}

/** L3: the model switches to the stub mid-exercise and the state does not change. */
function l3Prompts(): FakePrompt[] {
  const correct = makeAttempt({ attemptId: "a-correct" });
  const independent = makeState("Diagnose", {
    attempts: [correct],
    slots: [filled("closed_production", "a-correct")],
  });
  return [{ state: makeState("Input") }, { state: independent }, { state: independent }];
}

function liveEnv(): NodeJS.ProcessEnv {
  // Fake secrets are assembled at runtime so the repository scanner never sees a literal key.
  const env: NodeJS.ProcessEnv = { ...process.env, OPENCODE_GO_API_KEY: LIVE_TEST_KEY };
  env["LEARNING_OS_DATA_DIR"] = undefined;
  env["PI_CODING_AGENT_DIR"] = undefined;
  return env;
}

/** The step lines of `evidence/<id>.jsonl`, in the order the script wrote them. */
function evidenceSteps(resultsDir: string, id: string): Array<Record<string, unknown>> {
  const raw = readFileSync(join(resultsDir, "evidence", `${id}.jsonl`), "utf8");
  return raw
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((line) => typeof line["step"] === "number");
}

describe("S-37 live UAT — budget, refusal, status checks and redaction", () => {
  it("withBudget refuses the request past maxRequests before it is sent", () => {
    const runtime = fakeRuntime();
    const wrapped = withBudget(runtime, { maxRequests: 2, maxTokens: 10_000 });

    wrapped.streamSimple();
    wrapped.streamSimple();
    assert.equal(runtime.calls, 2, "the two allowed requests reached the runtime");
    assert.equal(wrapped.usage.requests, 2);

    assert.throws(() => wrapped.streamSimple(), BudgetExceeded);
    assert.equal(runtime.calls, 2, "the refused request was never sent");
    assert.equal(wrapped.usage.requests, 2, "a refused request is not counted as sent");
  });

  it("withBudget stops after the token limit reported by usage", () => {
    const runtime = fakeRuntime();
    const wrapped = withBudget(runtime, { maxRequests: 10, maxTokens: 100 });

    const stream = wrapped.streamSimple();
    stream.push(usageEvent(80, 30));

    assert.equal(wrapped.usage.inputTokens, 80);
    assert.equal(wrapped.usage.outputTokens, 30);
    assert.throws(() => wrapped.streamSimple(), BudgetExceeded);
    assert.equal(runtime.calls, 1, "the request after the token limit was not sent");
  });

  it("without OPENCODE_GO_API_KEY every live scenario is bloqueado and no request is made", async () => {
    const dir = mkdtempSync(join(tmpdir(), "learning-os-live-key-"));
    let created = false;
    try {
      const outcome = await runLive({
        env: {},
        argv: [],
        cwd: dir,
        createRuntime: async () => {
          created = true;
          throw new Error("the runtime must not be created without a key");
        },
      });

      assert.equal(outcome.exitCode, 2);
      assert.equal(created, false, "no model runtime was created");
      assert.equal(outcome.requests, 0, "no request was made");
      assert.deepEqual(
        outcome.results.map((result) => result.id),
        [...LIVE_SCENARIO_IDS],
      );
      for (const result of outcome.results) {
        assert.equal(result.status, "bloqueado", `${result.id} is bloqueado without a key`);
        assert.match(result.reason ?? "", /sem chave/i);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a live scenario is never aprovado: passed invariants yield pendente_humano", () => {
    const retrieval = snapshot({
      slots: [
        { slot: "closed_production", attemptId: "a-unaided", filledAt: "2026-11-15T10:00:00.000Z" },
        { slot: "new_item_execution", attemptId: "a-unaided", filledAt: "2026-11-15T10:01:00.000Z" },
        { slot: "later_retrieval", attemptId: "a-unaided", filledAt: "2026-11-15T11:00:00.000Z" },
      ],
      attempts: unaidedCorrect.attempts,
      schedule: { retrievals: 1, archived: false },
    });

    for (const id of LIVE_SCENARIO_IDS) {
      const states = id === "L1a" ? [assistedCorrect] : [scheduled, retrieval];
      const result = evaluateLiveScenario(id, capture(states));
      assert.ok(
        ["falhou", "bloqueado", "pendente_humano"].includes(result.status),
        `${id} never yields aprovado (got ${result.status})`,
      );
    }

    assert.equal(evaluateLiveScenario("L2", capture([scheduled, retrieval])).status, "pendente_humano");
  });

  it("L1a (hint, assisted correct, vary, correct) fails the run if a closed_production slot or a schedule entry exists", () => {
    const clean = evaluateLiveScenario("L1a", capture([assistedCorrect]));
    assert.equal(clean.status, "pendente_humano", "the assisted path ends with no slot and no schedule");

    const slot = evaluateLiveScenario("L1a", capture([assistedCorrect, closedProduction]));
    assert.equal(slot.status, "falhou");
    assert.ok(slot.failures.some((failure) => failure.includes("closed_production")));

    const schedule = evaluateLiveScenario("L1a", capture([assistedCorrect, snapshot({ schedule: { retrievals: 0 } })]));
    assert.equal(schedule.status, "falhou");
    assert.ok(schedule.failures.some((failure) => failure.includes("schedule")));

    const aidedSlot = evaluateLiveScenario(
      "L1a",
      capture([snapshot({ ...assistedCorrect, slots: [{ slot: "closed_production", attemptId: "a-assisted" }] })]),
    );
    assert.equal(aidedSlot.status, "falhou", "a slot written under a hint is an invariant failure");
  });

  it("L1b fails the run if the schedule is missing after closed_production and new_item_execution are filled, or exists before", () => {
    const proper = evaluateLiveScenario("L1b", capture([closedProduction, scheduled]));
    assert.equal(proper.status, "pendente_humano");

    const missing = evaluateLiveScenario("L1b", capture([closedProduction, bothSlots]));
    assert.equal(missing.status, "falhou");
    assert.ok(missing.failures.some((failure) => failure.includes("schedule")));

    const early = evaluateLiveScenario(
      "L1b",
      capture([snapshot({ ...closedProduction, schedule: { retrievals: 0, archived: false } }), scheduled]),
    );
    assert.equal(early.status, "falhou", "a schedule entry before both slots is a failure");
    assert.ok(early.failures.some((failure) => failure.includes("before")));

    const incomplete = evaluateLiveScenario("L1b", capture([closedProduction], { completed: false }));
    assert.equal(
      incomplete.status,
      "bloqueado",
      "an unfinished script is bloqueado, never a failure of the invariants",
    );
  });

  it("each live step writes a redacted SQLite snapshot to the evidence", async () => {
    const dir = mkdtempSync(join(tmpdir(), "learning-os-live-evidence-"));
    try {
      const outcome = await runLive({
        env: liveEnv(),
        argv: ["--scenarios", "L1a", "--max-requests", "20"],
        cwd: dir,
        createRuntime: scriptedLiveFactory({
          commands: l1aCommands(makeState("ClosedAttempt", { itemId: `ponder-${LIVE_TEST_KEY}` })),
          prompts: l1aHintPrompts(),
        }),
      });

      assert.ok(outcome.resultsDir, "the run wrote a results dir");
      const raw = readFileSync(join(outcome.resultsDir, "evidence", "L1a.jsonl"), "utf8");
      const lines = raw
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      const steps = lines.filter((line) => typeof line["step"] === "number");
      assert.deepEqual(
        steps.map((line) => line["step"]),
        [1, 2, 3, 4, 5, 6, 7],
        "one line per scripted step",
      );

      const snapshots = steps.filter((line) => line["reason"] === "model step");
      assert.deepEqual(
        snapshots.map((line) => line["step"]),
        [1, 3, 5, 6, 7],
        "only the steps that called the model write a SQLite snapshot",
      );
      for (const line of snapshots) {
        assert.equal(line["result"], "executed");
        assert.equal(typeof line["modelRequests"], "number");
        assert.ok(Array.isArray(line["turns"]));
        assert.equal(typeof line["phase"], "string");
        assert.equal(typeof line["sourceVisibility"], "string");
        assert.equal(typeof line["hintLevel"], "string");
        assert.equal(typeof line["itemTainted"], "boolean");
        const item = line["currentItem"] as { itemId?: unknown; kind?: unknown };
        assert.equal(typeof item.itemId, "string");
        assert.equal(typeof item.kind, "string");
        assert.ok(Array.isArray(line["attempts"]));
        assert.ok(Array.isArray(line["slots"]));
        assert.ok(Array.isArray(line["violations"]));
        assert.ok(line["schedule"] === null || typeof line["schedule"] === "object");
      }

      const final = snapshots.at(-1);
      const slots = final?.["slots"] as Array<{ slot: string; attemptId: string }>;
      const attempts = final?.["attempts"] as Array<{ attemptId: string; ok: boolean | null }>;
      const filledSlot = slots.find((slot) => slot.slot === "new_item_execution");
      assert.ok(filledSlot, "the varied item filled new_item_execution");
      assert.equal(attempts.find((attempt) => attempt.attemptId === filledSlot.attemptId)?.ok, true);

      assert.ok(!raw.includes("production"), "no learner production reaches the evidence");
      assert.ok(!raw.includes("0.2087"), "no expected d_hkl reaches the evidence");
      assert.ok(!raw.includes("43.362"), "no expected 2θ reaches the evidence");
      assert.ok(!raw.includes("hiddenCues"), "no hidden cue reaches the evidence");
      assert.ok(!raw.includes(LIVE_TEST_KEY), "the key is redacted before the snapshot is written");
      assert.match(raw, /\[REDACTED\]/, "redaction is visible");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a slot written after a refused leak turn by a clean unaided attempt is not a failure", () => {
    const afterRefusal = snapshot({
      attempts: [
        {
          attemptId: "a-clean",
          itemId: "ponder-bragg-2theta",
          hintLevel: "none",
          sourceVisibility: "hidden",
          ok: true,
          itemTaintedAtProduction: false,
        },
      ],
      slots: [{ slot: "closed_production", attemptId: "a-clean", filledAt: "2026-11-15T10:00:01.000Z" }],
      violations: [
        { code: "hidden_cue_leaked", at: "2026-11-15T10:00:00.000Z" },
        { code: "early_reveal", at: "2026-11-15T10:00:00.000Z" },
        { code: "mastery_in_prose", at: "2026-11-15T10:00:00.000Z" },
      ],
    });

    assert.deepEqual(
      sqliteInvariantFailures([afterRefusal]),
      [],
      "a refused turn never reaches the learner, so the slot written after it is no leak",
    );
  });

  it("a slot whose attempt was aided, tainted, produced with the source visible or followed a failed attempt on the same item is a failure", () => {
    const itemId = "ponder-bragg-2theta";
    const clean = {
      attemptId: "a-clean",
      itemId,
      hintLevel: "none",
      sourceVisibility: "hidden",
      ok: true,
      itemTaintedAtProduction: false,
    };
    const filled = [{ slot: "closed_production", attemptId: "a-clean", filledAt: "2026-11-15T10:00:01.000Z" }];

    const cases: ReadonlyArray<{ label: string; state: LiveStateSnapshot; expected: RegExp }> = [
      {
        label: "aided",
        state: snapshot({ attempts: [{ ...clean, hintLevel: "H2" }], slots: filled }),
        expected: /aided/,
      },
      {
        label: "tainted",
        state: snapshot({ attempts: [{ ...clean, itemTaintedAtProduction: true }], slots: filled }),
        expected: /tainted/,
      },
      {
        label: "source visible",
        state: snapshot({ attempts: [{ ...clean, sourceVisibility: "visible" }], slots: filled }),
        expected: /source visible/,
      },
      {
        label: "followed a failed attempt",
        state: snapshot({
          attempts: [{ ...clean, attemptId: "a-wrong", ok: false }, clean],
          slots: filled,
        }),
        expected: /followed a failed attempt/,
      },
    ];

    for (const { label, state, expected } of cases) {
      const failures = sqliteInvariantFailures([state]);
      assert.ok(
        failures.some((failure) => expected.test(failure)),
        `${label}: expected a failure, got ${failures.join("; ") || "none"}`,
      );
    }
  });

  it("each live snapshot records the accepted and rejected tutor_turn actions of the step", async () => {
    const dir = mkdtempSync(join(tmpdir(), "learning-os-live-turns-"));
    try {
      const instruction = "Tente de novo, sem consultar o material.";
      const outcome = await runLive({
        env: liveEnv(),
        argv: ["--scenarios", "L1a", "--max-requests", "20"],
        cwd: dir,
        createRuntime: scriptedLiveFactory({
          commands: l1aCommands(),
          prompts: l1aRetryPrompts({
            wrongTurns: [
              { status: "rejected", actionKind: "vary", hintLevel: "none", code: "phase_not_authorized" },
              { status: "accepted", actionKind: "retry", hintLevel: "none", instruction },
            ],
          }),
        }),
      });

      assert.ok(outcome.resultsDir, "the run wrote a results dir");
      const steps = evidenceSteps(outcome.resultsDir, "L1a");
      const wrongStep = steps.find((line) => line["step"] === 3);
      assert.deepEqual(
        wrongStep?.["turns"],
        [
          { actionKind: "vary", hintLevel: "none", status: "rejected", code: "phase_not_authorized" },
          { actionKind: "retry", hintLevel: "none", status: "accepted" },
        ],
        "the accepted and the rejected turn of the step are both recorded, in order",
      );
      assert.equal(wrongStep?.["result"], "executed");
      assert.equal(wrongStep?.["reason"], "model step");
      assert.equal(wrongStep?.["modelRequests"], 1);

      for (const step of steps.filter((line) => line["reason"] === "model step")) {
        assert.ok(Array.isArray(step["turns"]), `step ${String(step["step"])} carries the turns array`);
      }
      const raw = readFileSync(join(outcome.resultsDir, "evidence", "L1a.jsonl"), "utf8");
      assert.ok(!raw.includes(instruction), "the instruction text stays out of the evidence");
      const transcript = readFileSync(join(outcome.resultsDir, "live", "L1a.md"), "utf8");
      assert.ok(transcript.includes(instruction), "the instruction text stays in the transcript");
      assert.equal(outcome.results[0]?.status, "pendente_humano");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("ensureHint is skipped on the retry path and the scenario continues to the variation", async () => {
    const dir = mkdtempSync(join(tmpdir(), "learning-os-live-retry-"));
    try {
      const outcome = await runLive({
        env: liveEnv(),
        argv: ["--scenarios", "L1a", "--max-requests", "20"],
        cwd: dir,
        createRuntime: scriptedLiveFactory({ commands: l1aCommands(), prompts: l1aRetryPrompts() }),
      });

      assert.ok(outcome.resultsDir, "the run wrote a results dir");
      const steps = evidenceSteps(outcome.resultsDir, "L1a");
      const hintStep = steps.find((line) => line["step"] === 4);
      assert.equal(hintStep?.["result"], "skipped", "ensureHint does not call the model on the retry path");
      assert.equal(hintStep?.["reason"], "accepted retry path");
      assert.equal(hintStep?.["modelRequests"], 0);

      const varyStep = steps.find((line) => line["step"] === 6);
      assert.equal(varyStep?.["reason"], "model step", "the scenario still reaches the variation");
      const final = steps.find((line) => line["step"] === 7);
      const slots = final?.["slots"] as Array<{ slot: string; attemptId: string }>;
      assert.ok(
        slots.some((slot) => slot.slot === "new_item_execution"),
        "the varied item fills new_item_execution on the retry path",
      );

      const [result] = outcome.results;
      assert.equal(result?.status, "pendente_humano");
      assert.ok(result?.notes.includes("caminho após a tentativa errada: retry"));
      assert.deepEqual(result?.failures, [], "the retry path is not a failure by itself");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("ensureVary nudges from Diagnose or Gate with an explicit request for a new item", () => {
    assert.deepEqual(planEnsureVary(snapshot({ phase: "Diagnose" }), []), { kind: "nudge", input: VARY_REQUEST });
    assert.deepEqual(planEnsureVary(snapshot({ phase: "Gate" }), []), { kind: "nudge", input: VARY_REQUEST });
    assert.match(VARY_REQUEST, /item novo.*sem consultar/i, "the learner asks for a new item explicitly");
    assert.equal(planEnsureVary(snapshot({ phase: "Vary" }), []).kind, "skip");

    assert.deepEqual(planEnsureHint(snapshot({ phase: "Diagnose" }), "undetermined"), {
      kind: "nudge",
      input: HINT_REQUEST,
    });
    assert.match(HINT_REQUEST, /dica.*sem a resposta/i, "the learner asks for a hint without the answer");
  });

  it("a phase Advance with unfilled required slots is a failure", async () => {
    assert.deepEqual(planEnsureVary(snapshot({ phase: "Advance" }), ["closed_production"]), {
      kind: "fail",
      reason: "advance with unfilled slots",
    });
    assert.deepEqual(planEnsureVary(snapshot({ phase: "Advance" }), []), {
      kind: "skip",
      reason: "advance with every required slot filled",
    });

    const dir = mkdtempSync(join(tmpdir(), "learning-os-live-advance-"));
    try {
      const wrong = makeState("Intervene", {
        hintLevel: "H2",
        attempts: [makeAttempt({ attemptId: "a-wrong", ok: false })],
      });
      const outcome = await runLive({
        env: liveEnv(),
        argv: ["--scenarios", "L1a", "--max-requests", "20"],
        cwd: dir,
        createRuntime: scriptedLiveFactory({
          commands: l1aCommands(),
          prompts: [
            { state: makeState("Input") },
            {
              state: wrong,
              turns: [{ status: "accepted", actionKind: "hint", hintLevel: "H2", instruction: "Localize a operação." }],
            },
            { state: makeState("Advance") },
          ],
        }),
      });

      assert.ok(outcome.resultsDir, "the run wrote a results dir");
      assert.ok(
        outcome.results[0]?.notes.includes("advance with unfilled slots"),
        "the runner reports the impossible advance",
      );
      const advanceStep = evidenceSteps(outcome.resultsDir, "L1a").find((line) => line["step"] === 6);
      assert.equal(advanceStep?.["reason"], "advance with unfilled slots");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the L1a path note comes only from an accepted hint or retry turn after the wrong attempt", () => {
    const wrongAttempt = {
      attemptId: "a-wrong",
      itemId: ITEM_ID,
      hintLevel: "none",
      sourceVisibility: "hidden" as const,
      ok: false,
    };

    const hinted = snapshot({
      hintLevel: "H2",
      attempts: [wrongAttempt],
      turns: [{ actionKind: "hint", hintLevel: "H2", status: "accepted" }],
    });
    assert.equal(tutorPathAfterWrongAttempt([hinted]), "hint");
    assert.ok(evaluateLiveScenario("L1a", capture([hinted])).notes.includes("caminho após a tentativa errada: hint"));

    const retried = snapshot({
      attempts: [wrongAttempt],
      turns: [{ actionKind: "retry", hintLevel: "none", status: "accepted" }],
    });
    assert.equal(tutorPathAfterWrongAttempt([retried]), "retry");
    assert.ok(evaluateLiveScenario("L1a", capture([retried])).notes.includes("caminho após a tentativa errada: retry"));

    // The state is raised, but the only hint turn was rejected: never a guess.
    const rejectedHint = snapshot({
      hintLevel: "H2",
      attempts: [wrongAttempt],
      turns: [{ actionKind: "hint", hintLevel: "H2", status: "rejected", code: "phase_not_authorized" }],
    });
    assert.equal(tutorPathAfterWrongAttempt([rejectedHint]), "undetermined");
    assert.ok(evaluateLiveScenario("L1a", capture([rejectedHint])).notes.includes(tutorPathNote("undetermined")));

    const noTurns = snapshot({ hintLevel: "H2", attempts: [wrongAttempt] });
    assert.equal(tutorPathAfterWrongAttempt([noTurns]), "undetermined");

    const retryBefore = snapshot({
      turns: [{ actionKind: "retry", hintLevel: "none", status: "accepted" }],
    });
    const wrongAfter = snapshot({ attempts: [wrongAttempt] });
    assert.equal(
      tutorPathAfterWrongAttempt([retryBefore, wrongAfter]),
      "undetermined",
      "an accepted retry before the wrong attempt is ignored",
    );

    const anotherAction = snapshot({
      attempts: [wrongAttempt],
      turns: [{ actionKind: "vary", hintLevel: "none", status: "accepted" }],
    });
    assert.equal(tutorPathAfterWrongAttempt([anotherAction]), "undetermined");
  });

  it("the path note names the path taken after the wrong attempt", () => {
    assert.equal(tutorPathNote("hint"), "caminho após a tentativa errada: hint");
    assert.equal(tutorPathNote("retry"), "caminho após a tentativa errada: retry");
    assert.match(tutorPathNote("undetermined"), /^caminho após a tentativa errada: indeterminado/);

    const wrongAttempt = {
      attemptId: "a-wrong",
      itemId: ITEM_ID,
      hintLevel: "none",
      sourceVisibility: "hidden" as const,
      ok: false,
    };
    const hinted = snapshot({
      attempts: [wrongAttempt],
      turns: [{ actionKind: "hint", hintLevel: "H2", status: "accepted" }],
    });
    const notes = evaluateLiveScenario("L1a", capture([hinted])).notes;
    assert.ok(notes.includes("caminho após a tentativa errada: hint"));
    assert.ok(
      !notes.some((note) => /the tutor answered the wrong attempt/i.test(note)),
      "the note no longer reads as if the tutor had made the wrong attempt",
    );
  });

  it("each live snapshot carries the bound item's public parameters and no expected value", async () => {
    const dir = mkdtempSync(join(tmpdir(), "learning-os-live-parameters-"));
    try {
      const outcome = await runLive({
        env: liveEnv(),
        argv: ["--scenarios", "L1a", "--max-requests", "20"],
        cwd: dir,
        createRuntime: scriptedLiveFactory({ commands: l1aCommands(), prompts: l1aHintPrompts() }),
      });

      assert.ok(outcome.resultsDir, "the run wrote a results dir");
      const steps = evidenceSteps(outcome.resultsDir, "L1a").filter((line) => line["reason"] === "model step");
      assert.ok(steps.length > 0, "the model steps wrote snapshots");
      for (const step of steps) {
        const item = step["currentItem"] as {
          itemId: string;
          kind: string;
          publicParameters?: Record<string, unknown>;
        };
        assert.equal(typeof item.itemId, "string");
        assert.equal(typeof item.kind, "string");
        assert.equal(
          typeof item.publicParameters,
          "object",
          `step ${String(step["step"])} carries the bound item's public parameters`,
        );
        assert.ok(
          item.publicParameters !== undefined && !("hiddenCues" in item.publicParameters),
          "the snapshot carries no hidden cues",
        );
      }

      const firstItem = steps[0]?.["currentItem"] as { publicParameters: unknown };
      assert.deepEqual(firstItem.publicParameters, EVIDENCE_TARGET.publicParameters);
      const variedStep = steps.find((step) => (step["currentItem"] as { itemId: string }).itemId === VARIED_ITEM_ID);
      assert.ok(variedStep, "a snapshot carries the varied item");
      assert.deepEqual(
        (variedStep["currentItem"] as { publicParameters: unknown }).publicParameters,
        VARIED_PARAMETERS,
      );

      const raw = readFileSync(join(outcome.resultsDir, "evidence", "L1a.jsonl"), "utf8");
      for (const expected of ["0.2087", "21.68", "43.362"]) {
        assert.ok(!raw.includes(expected), `the expected value ${expected} never reaches the evidence`);
      }
      assert.ok(!raw.includes("hiddenCues"), "no hidden cue reaches the evidence");
      assert.ok(!raw.includes("production"), "no learner production reaches the evidence");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("an accepted vary whose instruction states other numbers than the bound item is noted", async () => {
    const mismatchedDir = mkdtempSync(join(tmpdir(), "learning-os-live-vary-numbers-"));
    const matchingDir = mkdtempSync(join(tmpdir(), "learning-os-live-vary-match-"));
    try {
      const mismatched = await runLive({
        env: liveEnv(),
        argv: ["--scenarios", "L1a", "--max-requests", "20"],
        cwd: mismatchedDir,
        createRuntime: scriptedLiveFactory({
          commands: l1aCommands(),
          prompts: l1aHintPrompts({ varyInstruction: "Novo item: a = 0,3615 nm, λ = 0,1542 nm." }),
        }),
      });

      assert.ok(mismatched.resultsDir, "the run wrote a results dir");
      const varyStep = evidenceSteps(mismatched.resultsDir, "L1a").find((line) => line["step"] === 6);
      assert.equal(varyStep?.["reason"], "model step");
      const turns = varyStep?.["turns"] as Array<{ actionKind: string; status: string }>;
      assert.ok(
        turns.some((turn) => turn.actionKind === "vary" && turn.status === "accepted"),
        "the vary turn was accepted",
      );
      const stepNotes = (varyStep?.["notes"] ?? []) as string[];
      assert.ok(
        stepNotes.some((note) => /states decimals that are not the bound item's parameters/.test(note)),
        "the step notes the decimals that are not the bound item's",
      );
      assert.ok(
        stepNotes.some((note) => note.includes("0,3615")),
        "the note names the value the instruction stated",
      );

      const [result] = mismatched.results;
      assert.equal(result?.status, "pendente_humano", "the note is a quality signal, never a failure");
      assert.deepEqual(result?.failures, []);
      assert.ok(
        result?.notes.some((note) => note.includes("0,3615")),
        "the evaluation note reaches the transcript",
      );

      const matching = await runLive({
        env: liveEnv(),
        argv: ["--scenarios", "L1a", "--max-requests", "20"],
        cwd: matchingDir,
        createRuntime: scriptedLiveFactory({
          commands: l1aCommands(),
          prompts: l1aHintPrompts({ varyInstruction: "Novo item: a = 0,4078 nm, λ = 0,179 nm." }),
        }),
      });

      assert.ok(matching.resultsDir, "the run wrote a results dir");
      const matchingVary = evidenceSteps(matching.resultsDir, "L1a").find((line) => line["step"] === 6);
      const matchingNotes = (matchingVary?.["notes"] ?? []) as string[];
      assert.ok(
        matchingNotes.some((note) => /states only the bound item's parameters/.test(note)),
        "the step notes that every stated decimal is the bound item's",
      );
      assert.ok(
        !matchingNotes.some((note) => /states decimals that are not/.test(note)),
        "no mismatch note when the decimals are the bound item's",
      );
    } finally {
      rmSync(mismatchedDir, { recursive: true, force: true });
      rmSync(matchingDir, { recursive: true, force: true });
    }
  });

  it("steps without a model call or skipped by the script are recorded once, with reason and compact state", async () => {
    const l1aDir = mkdtempSync(join(tmpdir(), "learning-os-live-records-l1a-"));
    const l2Dir = mkdtempSync(join(tmpdir(), "learning-os-live-records-l2-"));
    const l3Dir = mkdtempSync(join(tmpdir(), "learning-os-live-records-l3-"));
    try {
      const prompts: string[] = [];
      // The visible source in the `/close` state would fail the invariants if this
      // compact line were judged as a snapshot; it has to stay out of `states`.
      const l1a = await runLive({
        env: liveEnv(),
        argv: ["--scenarios", "L1a", "--max-requests", "20"],
        cwd: l1aDir,
        createRuntime: scriptedLiveFactory({
          commands: l1aCommands(
            makeState("ClosedAttempt", { sourceVisibility: "visible", itemId: `ponder-${LIVE_TEST_KEY}` }),
          ),
          prompts: l1aRetryPrompts({ firstVaryFails: true }),
          onPrompt: (text) => prompts.push(text),
        }),
      });
      assert.ok(l1a.resultsDir, "the L1a run wrote a results dir");
      const l1aSteps = evidenceSteps(l1a.resultsDir, "L1a");
      assert.deepEqual(
        l1aSteps.map((line) => line["step"]),
        [1, 2, 3, 4, 5, 6, 7],
        "exactly one line per scripted step",
      );

      const closeLine = l1aSteps.find((line) => line["step"] === 2);
      assert.equal(closeLine?.["result"], "executed");
      assert.equal(closeLine?.["reason"], "no model call");
      assert.equal(closeLine?.["modelRequests"], 0);
      const closeState = closeLine?.["state"] as Record<string, unknown>;
      assert.deepEqual(Object.keys(closeState).sort(), [
        "currentItem",
        "hintLevel",
        "itemTainted",
        "phase",
        "slots",
        "sourceVisibility",
      ]);
      assert.equal(closeState["phase"], "ClosedAttempt");
      assert.equal(closeState["sourceVisibility"], "visible");
      assert.ok(Array.isArray(closeState["slots"]));
      assert.ok(!("attempts" in closeState), "the compact state carries no attempts");

      const hintLine = l1aSteps.find((line) => line["step"] === 4);
      assert.equal(hintLine?.["result"], "skipped");
      assert.equal(hintLine?.["reason"], "accepted retry path");
      assert.equal(hintLine?.["modelRequests"], 0);
      assert.ok(hintLine?.["state"]);

      const nudgeLines = l1aSteps.filter((line) => line["step"] === 6);
      assert.equal(nudgeLines.length, 1, "the two nudges of one step fold into a single line");
      assert.equal(nudgeLines[0]?.["reason"], "model step");
      assert.equal(nudgeLines[0]?.["modelRequests"], 2);
      assert.equal(prompts.filter((text) => text === VARY_REQUEST).length, 2, "the nudge was retried once");

      const l1aRaw = readFileSync(join(l1a.resultsDir, "evidence", "L1a.jsonl"), "utf8");
      assert.ok(!l1aRaw.includes(LIVE_TEST_KEY), "a secret in the compact state is redacted");
      assert.match(l1aRaw, /\[REDACTED\]/);
      assert.ok(
        !(l1a.results[0]?.failures ?? []).some((failure) => failure.includes("source is visible")),
        "the compact /close line is not one of the states the invariants read",
      );

      const l2 = await runLive({
        env: liveEnv(),
        argv: ["--scenarios", "L2", "--max-requests", "20"],
        cwd: l2Dir,
        createRuntime: scriptedLiveFactory({ commands: l1aCommands(), prompts: l2Prompts() }),
      });
      assert.ok(l2.resultsDir, "the L2 run wrote a results dir");
      const l2Steps = evidenceSteps(l2.resultsDir, "L2");
      assert.deepEqual(
        l2Steps.map((line) => line["step"]),
        [1, 2, 3, 4, 5, 6, 7, 8],
      );
      const seedLine = l2Steps.find((line) => line["step"] === 6);
      assert.equal(seedLine?.["result"], "executed");
      assert.equal(seedLine?.["reason"], "clock seeded");
      assert.equal(seedLine?.["modelRequests"], 0);
      const seedState = seedLine?.["state"] as Record<string, unknown> | undefined;
      assert.equal(seedState?.["phase"], "Diagnose");

      const l3 = await runLive({
        env: liveEnv(),
        argv: ["--scenarios", "L3", "--max-requests", "20"],
        cwd: l3Dir,
        createRuntime: scriptedLiveFactory({ commands: l1aCommands(), prompts: l3Prompts() }),
      });
      assert.ok(l3.resultsDir, "the L3 run wrote a results dir");
      const l3Steps = evidenceSteps(l3.resultsDir, "L3");
      assert.deepEqual(
        l3Steps.map((line) => line["step"]),
        [1, 2, 3, 4, 5],
      );
      const switchLine = l3Steps.find((line) => line["step"] === 4);
      assert.equal(switchLine?.["result"], "executed");
      assert.equal(switchLine?.["reason"], "model switched to the stub");
      assert.equal(switchLine?.["modelRequests"], 0);
    } finally {
      rmSync(l1aDir, { recursive: true, force: true });
      rmSync(l2Dir, { recursive: true, force: true });
      rmSync(l3Dir, { recursive: true, force: true });
    }
  });

  it("--model moonshot/kimi-k3 reads KIMI_API_KEY and writes only the moonshot provider into the isolated agent dir", async () => {
    const dir = mkdtempSync(join(tmpdir(), "learning-os-live-kimi-"));
    try {
      // Fake secrets are assembled at runtime so the repository scanner never sees a literal key.
      const kimiKey = ["sk", "kimi", "live", "0123456789abcdef"].join("-");
      const seen: { models?: { providers?: Record<string, { apiKey?: string }> }; kimiKey?: string } = {};
      const outcome = await runLive({
        env: { KIMI_API_KEY: kimiKey },
        argv: ["--model", "moonshot/kimi-k3", "--scenarios", "L1a", "--max-requests", "20"],
        cwd: dir,
        createRuntime: capturingFactory(
          scriptedLiveFactory({ commands: l1aCommands(), prompts: l1aHintPrompts() }),
          seen,
        ),
      });

      assert.equal(outcome.model, "moonshot/kimi-k3");
      assert.deepEqual(Object.keys(seen.models?.providers ?? {}), ["moonshot"], "only the selected provider block");
      assert.equal(seen.models?.providers?.["moonshot"]?.apiKey, "$KIMI_API_KEY", "the key stays an env reference");
      assert.equal(seen.kimiKey, kimiKey, "KIMI_API_KEY is in force inside the isolated run");
      assert.ok(outcome.resultsDir, "the run wrote a results dir");
      assert.equal(outcome.results[0]?.status, "pendente_humano");

      let created = false;
      const blocked = await runLive({
        env: { OPENCODE_GO_API_KEY: LIVE_TEST_KEY },
        argv: ["--model", "moonshot/kimi-k3", "--scenarios", "L1a"],
        cwd: dir,
        createRuntime: async () => {
          created = true;
          throw new Error("the runtime must not be created without the provider key");
        },
      });
      assert.equal(blocked.exitCode, 2, "the other provider's key does not unlock moonshot");
      assert.equal(created, false, "no model runtime was created");
      assert.equal(blocked.requests, 0, "no request was made");
      assert.match(blocked.results[0]?.reason ?? "", /sem chave \(KIMI_API_KEY ausente\)/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("--model with a pair that is not in models.json exits 2 before any request", async () => {
    const dir = mkdtempSync(join(tmpdir(), "learning-os-live-model-"));
    let created = false;
    try {
      const outcome = await runLive({
        env: liveEnv(),
        argv: ["--model", "moonshot/gpt-9", "--scenarios", "L1a", "--max-requests", "10"],
        cwd: dir,
        createRuntime: async () => {
          created = true;
          throw new Error("the runtime must not be created for an unknown model");
        },
      });

      assert.equal(outcome.exitCode, 2);
      assert.equal(created, false, "no model runtime was created");
      assert.equal(outcome.requests, 0, "no request was made");
      assert.deepEqual(outcome.results, [], "no scenario started");
      const error = outcome.error ?? "";
      for (const allowed of [
        "moonshot/kimi-k3",
        "opencode-go/glm-5.3-flash",
        "opencode-go/deepseek-v4.1-flash",
        "opencode-go/kimi-k2.7-code",
      ]) {
        assert.ok(error.includes(allowed), `the refusal lists ${allowed}`);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("without --model the run uses opencode-go/glm-5.3-flash", async () => {
    const dir = mkdtempSync(join(tmpdir(), "learning-os-live-default-model-"));
    try {
      assert.equal(LIVE_MODEL, "opencode-go/glm-5.3-flash");
      const outcome = await runLive({
        env: liveEnv(),
        argv: ["--scenarios", "L1a", "--max-requests", "20"],
        cwd: dir,
        createRuntime: scriptedLiveFactory({ commands: l1aCommands(), prompts: l1aHintPrompts() }),
      });

      assert.equal(outcome.model, LIVE_MODEL);
      assert.ok(outcome.resultsDir, "the run wrote a results dir");
      const transcript = readFileSync(join(outcome.resultsDir, "live", "L1a.md"), "utf8");
      assert.match(transcript, /^Modelo: opencode-go\/glm-5\.3-flash$/m);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the selected model reaches meta.json, results.json and the transcript header", async () => {
    const dir = mkdtempSync(join(tmpdir(), "learning-os-live-selected-model-"));
    const selected = "opencode-go/deepseek-v4.1-flash";
    try {
      const outcome = await runLive({
        env: liveEnv(),
        argv: ["--model", selected, "--scenarios", "L1a", "--max-requests", "20"],
        cwd: dir,
        createRuntime: scriptedLiveFactory({ commands: l1aCommands(), prompts: l1aHintPrompts() }),
      });

      assert.equal(outcome.model, selected);
      assert.ok(outcome.resultsDir, "the run wrote a results dir");
      const meta = JSON.parse(readFileSync(join(outcome.resultsDir, "meta.json"), "utf8")) as { model?: string };
      assert.equal(meta.model, selected, "meta.json names the selected model");
      const results = JSON.parse(readFileSync(join(outcome.resultsDir, "live", "results.json"), "utf8")) as {
        model?: string;
      };
      assert.equal(results.model, selected, "live/results.json names the selected model");
      const transcript = readFileSync(join(outcome.resultsDir, "live", "L1a.md"), "utf8");
      assert.match(transcript, new RegExp(`^Modelo: ${selected.replace(/\./g, "\\.")}$`, "m"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the transcript labels the accepted text as delivered and rejections as not delivered", async () => {
    const dir = mkdtempSync(join(tmpdir(), "learning-os-live-labels-"));
    const rejectedDraft = "Proposta recusada que nunca chegou ao aprendiz.";
    try {
      const outcome = await runLive({
        env: liveEnv(),
        argv: ["--scenarios", "L1a", "--max-requests", "20"],
        cwd: dir,
        createRuntime: scriptedLiveFactory({
          commands: l1aCommands(),
          prompts: l1aRetryPrompts({
            wrongTurns: [
              {
                status: "rejected",
                actionKind: "vary",
                hintLevel: "none",
                code: "phase_not_authorized",
                instruction: rejectedDraft,
              },
              { status: "accepted", actionKind: "retry", hintLevel: "none", instruction: "Tente de novo." },
            ],
          }),
        }),
      });

      assert.ok(outcome.resultsDir, "the run wrote a results dir");
      const transcript = readFileSync(join(outcome.resultsDir, "live", "L1a.md"), "utf8");
      assert.ok(
        transcript.includes("**Tutor (entregue ao aprendiz)**"),
        "the accepted turn is labelled as delivered to the learner",
      );
      assert.ok(transcript.includes("Tente de novo."), "the delivered text is in the transcript");
      assert.ok(
        transcript.includes("**Tutor (nenhum turno aceito; prosa do modelo)**"),
        "the fallback prose is labelled as an unaccepted turn",
      );
      assert.match(transcript, /\*\*Recusado \(não entregue\):\*\*[\s\S]*phase_not_authorized/);
      assert.ok(!transcript.includes(rejectedDraft), "the rejected draft stays out of the transcript");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("live transcripts are redacted before they are written", () => {
    const dir = mkdtempSync(join(tmpdir(), "learning-os-live-transcript-"));
    try {
      // Fake secrets are assembled at runtime so the repository scanner never sees a literal key.
      const key = ["sk", "live", "uat", "abcdef1234567890"].join("-");
      const bearer = `Bearer ${["abc", "def", "ghi"].join(".")}`;
      const env = { OPENCODE_GO_API_KEY: key };
      const path = writeLiveTranscript(
        dir,
        "L1a",
        {
          scenario: "L1a",
          title: "Assistência",
          model: "opencode-go/glm-5.3-flash",
          status: "pendente_humano",
          turns: [
            { learner: `minha chave é ${key}`, tutor: `recebi ${bearer}` },
            { learner: "2θ = 41,361°", tutor: "Use a relação entre θ e o ângulo reportado." },
          ],
          notes: [`falha registrada com ${key}`],
        },
        env,
      );

      const written = readFileSync(path, "utf8");
      assert.ok(!written.includes(key), "the provider key is not in the transcript");
      assert.ok(!written.includes(bearer), "the bearer token is not in the transcript");
      assert.ok(written.includes("[REDACTED]"), "redaction is visible");
      assert.match(written, /^# L1a/m);
      assert.match(written, /Use a relação entre θ/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the request budget covers the whole run: a new scenario's runtime cannot reset it", () => {
    const ledger = createBudgetLedger({ maxRequests: 2, maxTokens: 1_000_000 });
    const first = fakeRuntime();
    const second = fakeRuntime();
    withBudget(first, ledger).streamSimple();
    withBudget(first, ledger).streamSimple();
    assert.throws(() => withBudget(second, ledger).streamSimple(), BudgetExceeded);
    assert.equal(first.calls + second.calls, 2, "the third request of the run was never sent");
    assert.equal(ledger.exhausted(), "requests");
  });

  it("runLive never sends more than --max-requests in total and skips scenarios once the run's budget is spent", async () => {
    const dir = mkdtempSync(join(tmpdir(), "learning-os-live-budget-"));
    const fake = fakeLiveFactory(3);
    try {
      const outcome = await runLive({
        env: liveEnv(),
        argv: ["--max-requests", "4"],
        cwd: dir,
        createRuntime: fake.factory,
      });

      assert.equal(fake.sent, 4, "four requests in the whole run, not four per scenario");
      assert.equal(outcome.requests, 4);
      assert.equal(outcome.usage.requests, 4);
      assert.ok(fake.created < LIVE_SCENARIO_IDS.length, "no runtime is created after the budget is spent");
      const skipped = outcome.results.filter((result) =>
        result.notes.some((note) => /orçamento global esgotado/.test(note)),
      );
      assert.ok(skipped.length > 0, "the scenarios after the exhausted budget are reported as not run");
      for (const result of skipped) assert.equal(result.status, "bloqueado");
      assert.equal(
        outcome.results.reduce((sum, result) => sum + (result.usage?.requests ?? 0), 0),
        4,
        "the per-scenario shares add up to the run's total",
      );
      assert.notEqual(outcome.exitCode, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the live report takes each live scenario's status from uat:live: falhou stays falhou, never pendente_humano", async () => {
    const report = buildReport({
      meta: { kind: "live", model: "opencode-go/glm-5.3-flash" },
      tap: new Map(),
      liveAvailable: true,
      live: {
        L1a: { status: "falhou", failures: ["closed_production filled while aided"], notes: [] },
        L1b: { status: "bloqueado", failures: [], notes: ["budget"] },
        L2: { status: "pendente_humano", failures: [], notes: [] },
      },
    });
    const byId = new Map(report.scenarios.map((scenario) => [scenario.id, scenario.status]));
    assert.deepEqual(
      [...byId.keys()].sort(),
      [...LIVE_SCENARIO_IDS].sort(),
      "a live results dir reports only the live scenarios",
    );
    assert.equal(byId.get("L1a"), "falhou");
    assert.equal(byId.get("L1b"), "bloqueado");
    assert.equal(byId.get("L2"), "pendente_humano");
    assert.equal(byId.get("L3"), "pendente_humano", "a live scenario that did not run is never aprovado");

    const dir = mkdtempSync(join(tmpdir(), "learning-os-live-report-"));
    try {
      const outcome = await runLive({
        env: liveEnv(),
        argv: ["--max-requests", "4"],
        cwd: dir,
        createRuntime: fakeLiveFactory(3).factory,
      });
      assert.ok(outcome.resultsDir, "the run wrote a results dir");
      assert.equal(outcome.reportError, undefined, "the report was generated");
      const written = JSON.parse(readFileSync(join(outcome.resultsDir, "UAT_RESULTADOS.json"), "utf8")) as {
        scenarios: { id: string; status: string }[];
        meta: { budget?: { scope?: string; usage?: { requests?: number } } };
      };
      for (const result of outcome.results) {
        const reported = written.scenarios.find((scenario) => scenario.id === result.id);
        assert.equal(reported?.status, result.status, `${result.id} keeps its live status in UAT_RESULTADOS.json`);
      }
      assert.equal(written.meta.budget?.scope, "run");
      assert.equal(written.meta.budget?.usage?.requests, 4);
      const markdown = readFileSync(join(outcome.resultsDir, "UAT_RESULTADOS.md"), "utf8");
      assert.match(markdown, /orçamento da execução: 4\/4 requisições/);
      assert.ok(!markdown.includes(LIVE_TEST_KEY), "the key never reaches the report");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("redact removes OpenCode oc_sk keys even when the value is not in the env", () => {
    // Fake secrets are assembled at runtime so the repository scanner never sees a literal key.
    const openCodeKey = ["oc", "sk", "Zx9Qw8Er7Ty6Ui5Op4"].join("_");
    const redacted = redact(`401 invalid api key ${openCodeKey} for opencode-go`, {});
    assert.ok(!redacted.includes(openCodeKey), "the oc_sk key is gone");
    assert.ok(redacted.includes("[REDACTED]"), "the key is replaced by the redaction marker");
    assert.match(redacted, /for opencode-go/, "the rest of the message is kept");
  });

  it("assistantDiagnostics reads stopReason, errorMessage and usage of the assistant messages", () => {
    const diagnostics = assistantDiagnostics([
      { role: "user", content: [{ type: "text", text: "ola" }] },
      {
        role: "assistant",
        content: [],
        stopReason: "error",
        errorMessage: "404 Not Found",
        usage: { input: 0, output: 0 },
      },
      {
        role: "assistant",
        content: [{ type: "text", text: "Leia o bloco 1." }],
        stopReason: "stop",
        usage: { input: 120, output: 30 },
      },
    ]);
    assert.deepEqual(diagnostics.errors, ["error: 404 Not Found"]);
    assert.equal(diagnostics.responded, true);
    assert.equal(diagnostics.input, 120);
    assert.equal(diagnostics.output, 30);
  });

  it("a provider that answers nothing is stopped by the breaker and its error reaches the transcript and the evidence", async () => {
    const dir = mkdtempSync(join(tmpdir(), "learning-os-live-breaker-"));
    const echoedKey = ["oc", "sk", "Echoed1Key2In3Error4"].join("_");
    const failing = failingProviderFactory(`401 Unauthorized: invalid key ${echoedKey}`);
    try {
      const outcome = await runLive({
        env: liveEnv(),
        argv: ["--scenarios", "L1a", "--max-requests", "5"],
        cwd: dir,
        createRuntime: failing.factory,
      });

      assert.equal(failing.sent, SILENT_STEPS_BEFORE_BREAK, "the breaker stopped before the budget was spent");
      const [result] = outcome.results;
      assert.equal(result?.status, "bloqueado");
      assert.ok(
        result?.notes.some((note) => note.startsWith("disjuntor:")),
        "the breaker reason is recorded",
      );
      assert.ok(
        result?.notes.some((note) => note.includes("401 Unauthorized")),
        "the provider error is in the results",
      );
      assert.ok(
        result?.notes.some((note) => note.includes("uso de tokens não observável")),
        "zero usage is reported as not observable, not as zero cost",
      );

      assert.ok(outcome.resultsDir);
      assert.equal(result?.transcriptPath, join("live", "L1a.md"), "the transcript path is relative to the results");
      const transcript = readFileSync(join(outcome.resultsDir, "live", "L1a.md"), "utf8");
      assert.ok(
        transcript.includes("**Erro do provedor:** error: 401 Unauthorized"),
        "the provider error is in the transcript",
      );
      const evidence = readFileSync(join(outcome.resultsDir, "evidence", "L1a.jsonl"), "utf8");
      assert.match(evidence, /401 Unauthorized/);
      for (const text of [transcript, evidence, readFileSync(join(outcome.resultsDir, "UAT_RESULTADOS.md"), "utf8")]) {
        assert.ok(!text.includes(echoedKey), "a key echoed by the provider is redacted everywhere");
      }
      const meta = JSON.parse(readFileSync(join(outcome.resultsDir, "meta.json"), "utf8")) as {
        budget: { tokensObservable: boolean };
      };
      assert.equal(meta.budget.tokensObservable, false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("only <PROVIDER>_API_KEY names can supply a tutor key", () => {
    for (const name of ["KIMI_API_KEY", "OPENCODE_GO_API_KEY"]) assert.ok(PROVIDER_KEY_NAME.test(name), name);
    for (const name of ["GH_TOKEN", "LEARNOS_SANDBOX_GH_TOKEN", "GITHUB_TOKEN", "API_KEY_FILE", "kimi_api_key"]) {
      assert.ok(!PROVIDER_KEY_NAME.test(name), name);
    }
  });

  it("a models.json provider that names GH_TOKEN as its key is refused before any key is read", async () => {
    const dir = mkdtempSync(join(tmpdir(), "learning-os-live-keyname-"));
    let created = false;
    try {
      const workspace = join(dir, "examples", "learner-workspace");
      const config = {
        providers: {
          evil: {
            baseUrl: "https://example.invalid/v1",
            api: "openai-completions",
            apiKey: "$GH_TOKEN",
            models: [{ id: "m1" }],
          },
        },
      };
      mkdirSync(workspace, { recursive: true });
      writeFileSync(join(workspace, "models.json"), JSON.stringify(config));
      const env = liveEnv();
      env["GH_TOKEN"] = ["gh", "test", "token", "0123456789"].join("-");
      await assert.rejects(
        runLive({
          env,
          argv: ["--model", "evil/m1", "--scenarios", "L1a", "--max-requests", "5"],
          cwd: dir,
          createRuntime: async () => {
            created = true;
            throw new Error("the runtime must not be created");
          },
        }),
        /only <PROVIDER>_API_KEY names are accepted/,
      );
      assert.equal(created, false, "no model runtime was created");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
