/**
 * S-109 — V2.5 in `uat:auto`: one exam simulation and one investigation, plus
 * the checklist proofs whose own acceptance tests live outside `tests/runtime`
 * and `tests/uat`.
 *
 * The two end-to-end scenarios drive the real harness, the real SQLite stores,
 * the real extension hooks and commands through a recording host: `/exam` draws
 * from an official bank, records answers without feedback, submits at the
 * deadline and grades the discursive answer as formative; `/investigate` walks
 * formulate → first_solution → critique → revision → evaluation, hides the
 * tutor's predicted solution while evaluating and closes with `inconclusiva`.
 *
 * `uat:auto` runs only `tests/runtime` and `tests/uat`, so the V2.5 checklist
 * proofs that live in `tests/core` and `tests/state` (S-102, S-103, S-106,
 * S-108) are re-asserted here under the exact names of those specs. The runner
 * itself is not changed for this spec.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { type Clock, Harness, MemoryStore } from "../../src/core/controller.ts";
import { drawQuestions, readExamParameters } from "../../src/core/exam.ts";
import {
  allowedInvestigationActions,
  INVESTIGATION_OUTCOMES,
  type InvestigationEntry,
  type InvestigationSnapshot,
  isInvestigationOutcome,
  takeInvestigationAction,
} from "../../src/core/investigation.ts";
import { allowedActions } from "../../src/core/policy.ts";
import { assertNeutral, habitCounts, NEUTRALITY_BLOCKLIST } from "../../src/core/portfolio.ts";
import type { Rubric } from "../../src/core/rubric.ts";
import type { SessionMode, Target, TutorTurn } from "../../src/core/types.ts";
import { crystallographyPack, expectedValues, readParameters } from "../../src/packs/crystallography/index.ts";
import { type QuestionBankInput, type QuestionMeta, SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import type { SqliteLearnerStore } from "../../src/state/learner-store.ts";

// Pi resolves `typebox` for extensions; plain Node cannot. The tools only build
// schema objects the fake host stores, so the shim needs no validation.
const TYPEBOX_SHIM = `
export const Type = {
  Object: (properties, options) => ({ type: "object", properties, ...options }),
  String: (options) => ({ type: "string", ...options }),
  Optional: (schema) => ({ ...schema, optional: true }),
  Union: (schemas) => ({ anyOf: schemas }),
  Literal: (value) => ({ const: value }),
  Null: () => ({ type: "null" }),
  Boolean: (options) => ({ type: "boolean", ...options }),
};
`;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "typebox") {
      return { url: `data:text/javascript,${encodeURIComponent(TYPEBOX_SHIM)}`, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const EXAM_BANK = "concurso-2024";
const SENTINEL_ANSWER = "0,2087 nm";
const DISCURSIVE_ANSWER = "O pico alarga porque o cristalito tem tamanho finito.";
const PREDICTION = "2d senθ = nλ; com d = a/√(h²+k²+l²), o pico (111) cai em 2θ = 43,36°.";

const RUBRIC: Rubric = {
  rubricId: "rub-discursiva",
  official: false,
  criteria: [
    {
      id: "conteudo",
      title: "Conteúdo",
      levels: [
        { score: 0, descriptor: "Não aborda o tema." },
        { score: 2, descriptor: "Aborda o tema com precisão." },
      ],
    },
    {
      id: "clareza",
      title: "Clareza",
      levels: [
        { score: 0, descriptor: "Confuso." },
        { score: 1, descriptor: "Claro." },
      ],
    },
  ],
};

const SCORES = {
  rubricId: "rub-discursiva",
  scores: [
    { criterionId: "conteudo", score: 2, justification: "Explica o efeito do tamanho finito." },
    { criterionId: "clareza", score: 1, justification: "Frase direta e legível." },
  ],
};

const BANK: QuestionBankInput = {
  bankId: EXAM_BANK,
  origin: "official",
  board: "CEBRASPE",
  year: 2024,
  notice: { title: "Edital 1/2024", rubricIds: [RUBRIC.rubricId] },
  rubrics: [RUBRIC],
  questions: [
    {
      questionId: "q-short",
      statement: "Calcule o espaçamento interplanar de (111) para a = 0,3615 nm.",
      kind: "short_answer",
      key: SENTINEL_ANSWER,
      skills: ["dhkl-cubic"],
    },
    {
      questionId: "q-mc",
      statement: "Qual é o espaçamento interplanar de (111)?",
      kind: "multiple_choice",
      options: ["0,2087 nm", "0,1808 nm"],
      key: "B",
      skills: ["dhkl-cubic"],
    },
    {
      questionId: "q-disc",
      statement: "Discuta o alargamento do pico pelo tamanho de cristalito.",
      kind: "discursive",
      rubricId: RUBRIC.rubricId,
      skills: ["writing"],
    },
  ],
};

// --- the recording host ----------------------------------------------------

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

interface ToolResult {
  content: Array<{ type: string; text?: string }>;
  details?: Record<string, unknown>;
}

interface ToolDefinition {
  name: string;
  execute(
    id: string,
    params: Record<string, unknown>,
    signal: unknown,
    onUpdate: unknown,
    ctx: unknown,
  ): Promise<ToolResult>;
}

type HookHandler = (event: unknown, ctx: unknown) => Promise<unknown> | unknown;

interface Session {
  harness: Harness;
  target: Target;
}

interface FakeRuntime {
  pi: {
    registerCommand(name: string, definition: CommandDefinition): void;
    registerTool(definition: ToolDefinition): void;
    on(event: string, handler: HookHandler): void;
    sendUserMessage(text: string): void;
  };
  paths: Paths;
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: Session | null;
  exploring: null;
  refreshUi(ctx: unknown): void;
}

interface StoresModule {
  resolveDataPaths(env: Record<string, string | undefined>): Paths;
  openStores(paths: Paths): { store: SqliteLearnerStore; evidence: SqliteEvidenceStore };
}

interface AdaptiveModule {
  registerAdaptiveCommands(rt: FakeRuntime): void;
}

interface RegisterModule {
  register(rt: FakeRuntime): void;
}

interface ContextMessage {
  role: string;
  customType?: string;
  toolName?: string;
  content?: Array<{ type: string; text?: string }>;
  details?: unknown;
}

interface SessionEntry {
  type: "message";
  message: {
    role: "toolResult";
    toolName: string;
    content: Array<{ type: string; text?: string }>;
    details?: unknown;
  };
}

interface CapturedContext {
  hasUI: boolean;
  cwd: string;
  ui: {
    setStatus: () => void;
    setWidget: () => void;
    notify: (message: string) => void;
  };
  modelRegistry: {
    find(provider: string, modelId: string): unknown;
    complete(model: unknown, context: unknown): Promise<unknown>;
  };
  sessionManager: { getEntries: () => readonly SessionEntry[] };
}

interface RuntimeContext {
  rt: FakeRuntime;
  commands: Map<string, CommandDefinition>;
  tools: Map<string, ToolDefinition>;
  handlers: Map<string, HookHandler[]>;
  ctx: CapturedContext;
  notifications: string[];
  entries: SessionEntry[];
  messages: ContextMessage[];
  rubricCalls: () => number;
}

async function loadModule<T>(path: string): Promise<T> {
  const url = new URL(`../../extensions/learning-os/${path}`, import.meta.url).href;
  return (await import(url)) as T;
}

/** A stub rubric helper: one completion, its request counted, no network. */
function stubRubric(): { modelRegistry: CapturedContext["modelRegistry"]; calls: () => number } {
  const model = {
    provider: "stub",
    id: "rubric",
    api: "stub-rubric",
    name: "Stub rubric helper",
    cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
  };
  let calls = 0;
  return {
    modelRegistry: {
      find(provider: string, modelId: string) {
        return provider === "stub" && modelId === "rubric" ? model : undefined;
      },
      async complete() {
        calls += 1;
        return {
          role: "assistant",
          api: model.api,
          provider: model.provider,
          model: model.id,
          content: [{ type: "text", text: JSON.stringify(SCORES) }],
          usage: {
            input: 100,
            output: 50,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 150,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.25 },
          },
          stopReason: "stop",
          timestamp: Date.now(),
        };
      },
    },
    calls: () => calls,
  };
}

async function withRuntime(run: (context: RuntimeContext) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learning-os-s109-"));
  const stores = await loadModule<StoresModule>("stores.ts");
  const paths = stores.resolveDataPaths({
    LEARNING_OS_DATA_DIR: dir,
    LEARNING_OS_PROFILE_DIR: dir,
  });
  const handles = stores.openStores(paths);

  const commands = new Map<string, CommandDefinition>();
  const tools = new Map<string, ToolDefinition>();
  const handlers = new Map<string, HookHandler[]>();
  const rt: FakeRuntime = {
    pi: {
      registerCommand(name, definition) {
        commands.set(name, definition);
      },
      registerTool(definition) {
        tools.set(definition.name, definition);
      },
      on(event, handler) {
        const list = handlers.get(event) ?? [];
        list.push(handler);
        handlers.set(event, list);
      },
      sendUserMessage: () => {},
    },
    paths,
    store: handles.store,
    evidence: handles.evidence,
    session: null,
    exploring: null,
    refreshUi: () => {},
  };

  const notifications: string[] = [];
  const entries: SessionEntry[] = [];
  const messages: ContextMessage[] = [];
  const helper = stubRubric();
  const ctx: CapturedContext = {
    hasUI: false,
    cwd: process.cwd(),
    ui: {
      setStatus: () => {},
      setWidget: () => {},
      notify: (message: string) => {
        notifications.push(message);
      },
    },
    modelRegistry: helper.modelRegistry,
    sessionManager: { getEntries: () => entries },
  };

  // The index composition order: the adaptive lane, the tools, then the hooks.
  (await loadModule<AdaptiveModule>("commands/adaptive/index.ts")).registerAdaptiveCommands(rt);
  (await loadModule<RegisterModule>("tools/tutor-turn.ts")).register(rt);
  (await loadModule<RegisterModule>("tools/investigation-note.ts")).register(rt);
  (await loadModule<RegisterModule>("hooks.ts")).register(rt);

  try {
    await run({
      rt,
      commands,
      tools,
      handlers,
      ctx,
      notifications,
      entries,
      messages,
      rubricCalls: helper.calls,
    });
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

function tool(tools: Map<string, ToolDefinition>, name: string): ToolDefinition {
  const definition = tools.get(name);
  assert.ok(definition, `${name} is registered`);
  return definition;
}

function textOf(result: ToolResult): string {
  return result.content.map((part) => part.text ?? "").join("\n");
}

/** Runs every `input` handler in registration order, as Pi chains them. */
async function submitText(handlers: Map<string, HookHandler[]>, text: string, ctx: unknown): Promise<string | null> {
  let current = text;
  for (const handler of handlers.get("input") ?? []) {
    const result = (await handler({ text: current }, ctx)) as { action?: string; text?: string } | undefined;
    if (result?.action === "handled") return null;
    if (result?.action === "transform") current = result.text ?? current;
  }
  return current;
}

/** Runs every `context` handler in registration order, as Pi chains them. */
async function modelMessages(
  handlers: Map<string, HookHandler[]>,
  messages: readonly ContextMessage[],
  ctx: unknown,
): Promise<readonly ContextMessage[]> {
  let current: readonly ContextMessage[] = messages;
  for (const handler of handlers.get("context") ?? []) {
    const result = (await handler({ messages: current }, ctx)) as { messages?: readonly ContextMessage[] } | undefined;
    if (result?.messages !== undefined) current = result.messages;
  }
  return current;
}

/** Stores a tool result in both views of the fake session, as Pi does. */
function storeResult(context: RuntimeContext, toolName: string, result: ToolResult): void {
  context.messages.push({ role: "toolResult", toolName, content: result.content, details: result.details });
  context.entries.push({
    type: "message",
    message: { role: "toolResult", toolName, content: result.content, details: result.details },
  });
}

function attachedSession(rt: FakeRuntime): Session {
  const session = rt.session;
  assert.ok(session, "an exercise is attached");
  return session;
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

/** The questions of the running exam, in the exact draw order. */
function examOrder(rt: FakeRuntime): QuestionMeta[] {
  const session = attachedSession(rt);
  const parameters = readExamParameters(session.target.publicParameters);
  assert.ok(parameters, "the target carries the exam parameters");
  const all = rt.evidence.listQuestions(parameters.bankId);
  const ids = drawQuestions(
    all,
    parameters.n,
    parameters.seed,
    parameters.skills === undefined
      ? { allowGenerated: parameters.allowGenerated }
      : { skills: parameters.skills, allowGenerated: parameters.allowGenerated },
  );
  const byId = new Map(all.map((question) => [question.questionId, question]));
  return ids.flatMap((questionId) => {
    const question = byId.get(questionId);
    return question === undefined ? [] : [question];
  });
}

function answerFor(question: QuestionMeta): string {
  if (question.kind === "multiple_choice") return "A";
  if (question.kind === "discursive") return DISCURSIVE_ANSWER;
  return SENTINEL_ANSWER;
}

describe("S-109 — V2.5 in uat:auto", () => {
  it("exam: draw, answer without feedback, deadline, report, discursive formativa", async () => {
    await withRuntime(async ({ rt, commands, handlers, ctx, notifications, rubricCalls }) => {
      rt.evidence.addBank(BANK);
      await command(commands, "rubric").handler("--model stub/rubric", ctx);
      await command(commands, "exam").handler(`${EXAM_BANK} --n 3 --min 30`, ctx);

      // 1. The draw is the bank's official questions, deterministic for the seed.
      const session = attachedSession(rt);
      let snapshot = session.harness.snapshot();
      assert.equal(snapshot.mode, "exam_simulation");
      assert.ok(snapshot.submittedAt === null, "the simulation is open");
      assert.ok(snapshot.deadlineAt, "the simulation carries a deadline");

      const order = examOrder(rt);
      assert.equal(order.length, 3);
      const parameters = readExamParameters(session.target.publicParameters);
      assert.ok(parameters);
      const all = rt.evidence.listQuestions(parameters.bankId);
      assert.deepEqual(
        drawQuestions(all, parameters.n, parameters.seed, { allowGenerated: parameters.allowGenerated }).map(
          (questionId) => questionId,
        ),
        order.map((question) => question.questionId),
        "the same seed draws the same questions",
      );
      assert.ok(
        order.every((question) => question.origin === "official"),
        "no AI-generated question enters an official simulation",
      );

      // 2. Each answer is recorded with no feedback; the tutor gets the marker only.
      for (const question of order) {
        const answer = answerFor(question);
        const transformed = await submitText(handlers, answer, ctx);
        assert.equal(transformed, "[resposta registrada]", "the tutor receives exactly the recorded marker");
        assert.equal(transformed?.includes(answer), false, "the tutor receives no answer content");
      }
      snapshot = session.harness.snapshot();
      assert.equal(snapshot.attempts.length, 3, "every answer went through the harness");
      assert.deepEqual(
        snapshot.attempts.map((attempt) => attempt.production),
        order.map((question) => answerFor(question)),
        "the raw answers stay in the attempts",
      );
      for (const notification of notifications) {
        assert.equal(notification.includes("acerto"), false, "no verdict before submission");
        assert.equal(notification.includes("erro"), false, "no verdict before submission");
      }

      // The injected state would carry a verification line; the exam strips it.
      const stateMessage: ContextMessage = {
        role: "custom",
        customType: "learning-os-state",
        content: [{ type: "text", text: "last_attempt_verification: failed" }],
      };
      const learnerMessage: ContextMessage = {
        role: "user",
        content: [{ type: "text", text: "[resposta registrada]" }],
      };
      const visible = await modelMessages(handlers, [learnerMessage, stateMessage], ctx);
      assert.deepEqual(visible, [learnerMessage]);
      assert.equal(JSON.stringify(visible).includes(SENTINEL_ANSWER), false);

      // 3. Submission scores against the key and grades the discursive answer.
      const before = session.harness.snapshot();
      await command(commands, "exam").handler("submit", ctx);
      const report = notifications.at(-1) ?? "";
      assert.match(report, /resultado do simulado/i);
      assert.match(report, /1\/3 respondidas/, "one correct answer out of three answered");
      assert.match(report, /pendentes: 0/, "the discursive answer was graded");
      assert.equal((report.match(/acerto ✓/g) ?? []).length, 1);
      assert.equal((report.match(/erro ✗/g) ?? []).length, 1);
      assert.match(report, /Conteúdo: 2\/2/, "each rubric criterion is in the report");
      assert.match(report, /Clareza: 1\/1/);
      assert.match(report, /nota: 3\/3 \(formativa — não oficial\)/, "a non-official rubric is formative");
      assert.match(report, /avaliadas por rubrica: 1/);

      const grading = rt.store.listRubricFeedback();
      assert.equal(grading.length, 1, "the grade is stored as rubric feedback");
      assert.equal(grading[0]?.label, "formativa");
      assert.equal(grading[0]?.answer, DISCURSIVE_ANSWER);
      assert.equal(rubricCalls(), 1, "one helper call per discursive answer");

      const after = session.harness.snapshot();
      assert.ok(after.submittedAt, "submit ends the simulation");
      assert.deepEqual(after.slots, before.slots, "a grade never fills a slot");
      assert.equal(after.attempts.length, before.attempts.length, "a grade is not an attempt");

      // 4. The deadline hands the next simulation in and refuses later answers.
      await command(commands, "exam").handler(`${EXAM_BANK} --n 3 --min 0.002`, ctx);
      const timed = attachedSession(rt);
      await delay(300);
      assert.ok(timed.harness.snapshot().submittedAt, "the deadline submits without a learner answer");

      const late = await submitText(handlers, SENTINEL_ANSWER, ctx);
      assert.notEqual(late, "[resposta registrada]", "a late answer never becomes a recorded answer");
      assert.ok(
        notifications.some((notification) => notification.includes("tempo esgotado")),
        "the deadline is announced",
      );
      const timedSnapshot = timed.harness.snapshot();
      assert.equal(timedSnapshot.attempts.length, 0, "a late answer is not recorded as an attempt");
      assert.deepEqual(timedSnapshot.slots, []);

      await command(commands, "exam").handler("", ctx);
      const deadlineReport = notifications.at(-1) ?? "";
      assert.match(deadlineReport, /não respondida/, "the report lists the unanswered questions");
      assert.match(deadlineReport, /0\/0 respondidas/);
    });
  });

  it("investigation: question, first solution, critique, revision, evaluation inconclusiva, prediction hidden during evaluation", async () => {
    await withRuntime(async (context) => {
      const { rt, commands, handlers, tools, ctx, notifications, messages } = context;

      // 1. The question opens the investigation; the first solution is stored
      // before any critique is allowed.
      await command(commands, "investigate").handler("Como medir o espaçamento d?", ctx);
      const investigation = rt.store.activeInvestigation();
      assert.ok(investigation, "the investigation is open");
      const id = investigation.investigationId;
      assert.equal(investigation.phase, "formulate");
      assert.deepEqual(
        rt.store.listInvestigationEntries(id).map((entry) => entry.kind),
        ["question"],
      );
      assert.deepEqual(allowedInvestigationActions("formulate", false), ["ask_question", "close"]);

      const firstSolution = "Pela Lei de Bragg, 2d senθ = nλ.";
      await submitText(handlers, firstSolution, ctx);
      assert.equal(rt.store.getInvestigation(id)?.phase, "critique");
      assert.deepEqual(
        rt.store.listInvestigationEntries(id).map((entry) => entry.kind),
        ["question", "first_solution"],
      );

      // 2. The tutor critiques, asks for a revision and the learner revises.
      const turn = tool(tools, "tutor_turn");
      const critique = await turn.execute(
        "critique",
        {
          phase: "critique",
          actionKind: "critique",
          instruction: "Sua conta não mostra o fator n.",
          sourceVisibility: "hidden",
          hintLevel: "none",
          diagnosis: null,
        },
        undefined,
        undefined,
        ctx,
      );
      assert.match(textOf(critique), /ACCEPTED \(investigation critique\)/);

      const revisionRequest = await turn.execute(
        "request-revision",
        {
          phase: "critique",
          actionKind: "request_revision",
          instruction: "Reescreva a relação mostrando o fator n.",
          sourceVisibility: "hidden",
          hintLevel: "none",
          diagnosis: null,
        },
        undefined,
        undefined,
        ctx,
      );
      assert.match(textOf(revisionRequest), /ACCEPTED \(investigation revision\)/);

      await submitText(handlers, "Revisão: 2d senθ = nλ, com n inteiro.", ctx);
      assert.deepEqual(
        rt.store.listInvestigationEntries(id).map((entry) => entry.kind),
        ["question", "first_solution", "critique", "revision"],
      );

      // 3. The tutor writes its prediction once, after the first solution; it is
      // tagged hidden and stored in the session.
      const note = await tool(tools, "investigation_note").execute(
        "note",
        { kind: "expected_solution", text: PREDICTION },
        undefined,
        undefined,
        ctx,
      );
      assert.ok(textOf(note).includes(PREDICTION));
      assert.deepEqual(note.details?.learningOsHidden, { kind: "expected_solution" });
      storeResult(context, "investigation_note", note);

      messages.unshift({ role: "user", content: [{ type: "text", text: "Avalie." }] });
      const before = await modelMessages(handlers, messages, ctx);
      assert.ok(
        before.some((message) => JSON.stringify(message.content ?? "").includes(PREDICTION)),
        "before the evaluation the prediction is part of the context",
      );

      // 4. The evaluation accepts `inconclusiva`; the evaluating turn never sees
      // the prediction.
      const evaluation = await turn.execute(
        "evaluate",
        {
          phase: "revision",
          actionKind: "evaluate",
          instruction: "A avaliação fica inconclusiva: a revisão ainda não separa as duas hipóteses.",
          sourceVisibility: "hidden",
          hintLevel: "none",
          diagnosis: null,
          investigationOutcome: "inconclusiva",
        },
        undefined,
        undefined,
        ctx,
      );
      assert.match(textOf(evaluation), /ACCEPTED \(investigation evaluation\)/);
      assert.equal(rt.store.activeInvestigation()?.phase, "evaluation");
      assert.equal(rt.store.activeInvestigation()?.outcome, "inconclusiva");

      const during = await modelMessages(handlers, messages, ctx);
      assert.equal(
        during.some((message) => JSON.stringify(message.content ?? "").includes(PREDICTION)),
        false,
        "the prediction leaves the model context in the evaluation",
      );
      assert.equal(
        during.some((message) => JSON.stringify(message.details ?? "").includes(PREDICTION)),
        false,
        "no hidden detail carries the prediction either",
      );

      // 5. The prediction stays unreadable until `/investigate close`.
      await command(commands, "investigate").handler("prediction", ctx);
      assert.equal(
        notifications.some((message) => message.includes(PREDICTION)),
        false,
        "the open investigation never reveals the prediction",
      );

      await command(commands, "investigate").handler("status", ctx);
      assert.match(notifications.at(-1) ?? "", /fase: evaluation/);
      assert.match(notifications.at(-1) ?? "", /resultado: inconclusiva/);

      await command(commands, "investigate").handler("close", ctx);
      assert.equal(notifications.at(-1), "Investigação encerrada.");
      const closed = rt.store.getInvestigation(id);
      assert.equal(closed?.phase, "closed");
      assert.equal(closed?.outcome, "inconclusiva");
      assert.ok(closed?.closedAt);

      await command(commands, "investigate").handler("prediction", ctx);
      assert.equal(notifications.at(-1), `Previsão do tutor:\n${PREDICTION}\n⋯ investigação: ${id}`);
    });
  });

  // --- S-102 proofs, copied from `tests/core/session-mode.test.ts` -------------

  const fixture = JSON.parse(
    readFileSync(new URL("../fixtures/ponder_bragg_2theta.json", import.meta.url), "utf8"),
  ) as {
    public_parameters: Record<string, unknown>;
  };

  const ponderTarget: Target = {
    targetId: "ponder-bragg-2theta",
    statement: "Calcular d_hkl cúbico e θ/2θ pela Lei de Bragg para Cu (111), λ = 0,1542 nm",
    domainId: crystallographyPack.id,
    domainVersion: crystallographyPack.version,
    retention: "fluente",
    requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
    hiddenCues: [],
    publicParameters: fixture.public_parameters,
  };

  /** d and θ are right; only 2θ is wrong. */
  const wrong = "d = 0.2087 nm; theta = 21.68; 2theta = 41.361";

  let tick = 0;
  const clock: Clock = {
    now: () => new Date(Date.UTC(2026, 10, 23, 12, 0, tick++)),
    id: () => `id-${tick++}`,
  };

  function begin(mode: SessionMode = "study", deadlineAt: string | null = null, store = new MemoryStore()): Harness {
    return Harness.begin(crystallographyPack, store, `s-${mode}-${tick}`, ponderTarget, clock, { mode, deadlineAt });
  }

  function turn(overrides: Partial<TutorTurn> & Pick<TutorTurn, "phase" | "actionKind" | "instruction">): TutorTurn {
    return { sourceVisibility: "hidden", hintLevel: "none", diagnosis: null, ...overrides };
  }

  function attemptTurn(): TutorTurn {
    return turn({
      phase: "ClosedAttempt",
      actionKind: "attempt",
      instruction: "Apresente a conta com a fonte fechada.",
    });
  }

  function submitCorrect(h: Harness) {
    const expected = expectedValues(readParameters(h.snapshot().currentItem.publicParameters));
    return h.submitAttempt(
      `d = ${expected.dhkl_nm.toFixed(4)} nm; theta = ${expected.theta_deg.toFixed(3)}; 2theta = ${expected.two_theta_deg.toFixed(3)}`,
    );
  }

  it("exam_simulation refuses hint, reveal, diagnose and intervene before submission", () => {
    const h = begin("exam_simulation");
    assert.equal(h.acceptTurn(attemptTurn()).status, "accepted");
    assert.equal(h.submitAttempt(wrong).slotFilled, null);
    assert.equal(h.phase, "Diagnose");
    const before = h.snapshot();

    const refused: ReadonlyArray<{ label: string; turn: TutorTurn }> = [
      {
        label: "hint",
        turn: turn({
          phase: "Diagnose",
          actionKind: "hint",
          instruction: "Pense no ângulo que o difratômetro reporta.",
          hintLevel: "H2",
          diagnosis: "sem_execucao",
        }),
      },
      {
        label: "reveal",
        turn: turn({
          phase: "Diagnose",
          actionKind: "hint",
          instruction: "Use o dobro de θ.",
          hintLevel: "reveal",
          diagnosis: "sem_selecao",
        }),
      },
      {
        label: "diagnosis",
        turn: turn({
          phase: "Diagnose",
          actionKind: "retry",
          instruction: "Refaça a conta.",
          diagnosis: "sem_modelo",
        }),
      },
      {
        label: "intervene",
        turn: turn({ phase: "Diagnose", actionKind: "vary", instruction: "Resolva o novo item com a fonte fechada." }),
      },
    ];

    for (const { label, turn: forbidden } of refused) {
      const decision = h.acceptTurn(forbidden);
      assert.equal(decision.status, "rejected", label);
      if (decision.status !== "rejected") return;
      assert.equal(decision.violation.code, "mode_forbids_action", label);
      assert.match(decision.errors.join(" "), new RegExp(label), label);
    }

    const after = h.snapshot();
    assert.equal(after.phase, before.phase);
    assert.equal(after.hintLevel, "none");
    assert.deepEqual(after.slots, before.slots);
    assert.deepEqual(after.attempts, before.attempts);
    assert.deepEqual(after.currentItem, before.currentItem);
    assert.deepEqual(allowedActions("Diagnose", { mode: "exam_simulation", submitted: false }), ["stop"]);
  });

  it("diagnostic_training records every help and later attempts are aided", () => {
    const store = new MemoryStore();
    const h = begin("diagnostic_training", null, store);
    assert.equal(h.acceptTurn(attemptTurn()).status, "accepted");
    assert.equal(h.submitAttempt(wrong).slotFilled, null);

    const hinted = h.acceptTurn(
      turn({
        phase: "Diagnose",
        actionKind: "hint",
        instruction: "Pense no ângulo que o difratômetro reporta.",
        hintLevel: "H2",
        diagnosis: "sem_execucao",
      }),
    );
    assert.equal(hinted.status, "accepted");
    assert.equal(h.phase, "Intervene");

    const intervened = h.acceptTurn(turn({ phase: "Intervene", actionKind: "retry", instruction: "Refaça a conta." }));
    assert.equal(intervened.status, "accepted");
    assert.equal(h.phase, "ClosedAttempt");

    const answer = submitCorrect(h);
    assert.equal(answer.verification.ok, true);
    assert.equal(answer.attempt.hintLevel, "H2", "the attempt carries the help level in force");
    assert.equal(answer.slotFilled, null, "an attempt after any help never credits");

    const helps = store.listHelpEvents(h.snapshot().sessionId);
    assert.equal(helps.length, 2, "the hint and the intervention are both recorded");
    assert.deepEqual(
      helps.map((event) => event.kind),
      ["hint", "intervene"],
    );
    assert.deepEqual(
      helps.map((event) => event.hintLevel),
      ["H2", "H2"],
    );
    for (const event of helps) assert.ok(!Number.isNaN(Date.parse(event.at)), "every help carries its time");
  });

  // --- S-103 proof, copied from `tests/state/question-banks.test.ts` ----------

  it("AI-generated questions live in their own bank and are labelled", () => {
    const store = new SqliteEvidenceStore(":memory:");
    const officialBank: QuestionBankInput = {
      bankId: "concurso-2024",
      origin: "official",
      board: "CEBRASPE",
      year: 2024,
      questions: [
        {
          questionId: "q-short",
          statement: "Calcule 2θ para Cu Kα e (111).",
          kind: "short_answer",
          key: SENTINEL_ANSWER,
          skills: ["bragg-law"],
        },
      ],
    };
    const generatedBank: QuestionBankInput = {
      bankId: "treino-ia",
      origin: "ai_generated",
      questions: [
        {
          questionId: "ai-q",
          statement: "Questão de treino gerada a partir do erro anterior.",
          kind: "short_answer",
          key: "RESPOSTA-GERADA-9931",
          skills: ["bragg-law"],
          origin: "ai_generated",
        },
      ],
    };
    try {
      store.addBank(officialBank);
      store.addBank(generatedBank);

      assert.deepEqual(
        store.listBanks().map((bank) => [bank.bankId, bank.origin, bank.questionCount]),
        [
          ["concurso-2024", "official", 1],
          ["treino-ia", "ai_generated", 1],
        ],
        "the generated question lives in its own, labelled bank",
      );
      assert.equal(store.getQuestion("ai-q")?.origin, "ai_generated", "the question is labelled by its own bank");
      assert.deepEqual(store.verifyAnswer("ai-q", "RESPOSTA-GERADA-9931"), { ok: true });

      // An official bank cannot smuggle a generated question into itself.
      const officialQuestion = officialBank.questions[0];
      assert.ok(officialQuestion, "the official bank has a question");
      assert.throws(() =>
        store.addBank({
          ...officialBank,
          bankId: "oficial-com-ia",
          questions: [{ ...officialQuestion, questionId: "ai-q", origin: "ai_generated" }],
        }),
      );
      // A question belongs to exactly one bank: a second import cannot reuse its id.
      assert.throws(() =>
        store.addBank({
          ...officialBank,
          bankId: "outra-oficial",
          questions: [{ ...officialQuestion, questionId: "ai-q" }],
        }),
      );
      assert.equal(store.getBank("oficial-com-ia"), null, "the refused bank was not stored");
    } finally {
      store.close();
    }
  });

  // --- S-106 proof, copied from `tests/core/investigation.test.ts` ------------

  it("the evaluation accepts exactly the four outcomes, inconclusiva included", () => {
    assert.deepEqual([...INVESTIGATION_OUTCOMES], ["sustentada", "promissora", "refutada", "inconclusiva"]);

    const at = "2026-11-23T12:00:00.000Z";
    const entry = (
      kind: InvestigationEntry["kind"],
      author: InvestigationEntry["author"],
      text: string,
    ): InvestigationEntry => ({ kind, author, text, at });
    const entries: InvestigationEntry[] = [
      entry("question", "learner", "Por que a difração de raios X depende do espaçamento?"),
      entry("first_solution", "learner", "Porque a diferença de caminho muda a fase."),
      entry("critique", "tutor", "A diferença de caminho precisa aparecer na conta."),
      entry("revision", "learner", "Δ = 2d senθ, então a condição é 2d senθ = nλ."),
    ];
    const ready: InvestigationSnapshot = { phase: "revision", outcome: null, entries };

    for (const outcome of INVESTIGATION_OUTCOMES) {
      assert.equal(isInvestigationOutcome(outcome), true);
      const decision = takeInvestigationAction(ready, {
        action: "evaluate",
        outcome,
        text: "A revisão responde à crítica.",
        at,
      });
      assert.equal(decision.ok, true, `${outcome} is a legitimate evaluation`);
      if (decision.ok) {
        assert.equal(decision.outcome, outcome);
        assert.equal(decision.phase, "evaluation");
        assert.equal(decision.entry?.kind, "evaluation");
      }
    }
    assert.equal(isInvestigationOutcome("falhou"), false);

    const refused = takeInvestigationAction(ready, {
      action: "evaluate",
      outcome: "falhou" as never,
      text: "A revisão falhou.",
      at,
    });
    assert.equal(refused.ok, false);
    if (!refused.ok) assert.match(refused.errors.join(" "), /sustentada, promissora, refutada, inconclusiva/);
  });

  // --- S-108 proof, copied from `tests/core/portfolio.test.ts` ----------------

  it("labels are neutral; personal judgments are refused", () => {
    // The list is pinned: adding or removing a word is a deliberate change.
    assert.deepEqual(
      [...NEUTRALITY_BLOCKLIST],
      [
        "você é",
        "tu és",
        "tem dificuldade",
        "dificuldade em aprender",
        "preguiçoso",
        "preguiçosa",
        "preguiça",
        "inteligente",
        "burro",
        "burra",
        "incapaz",
        "desatento",
        "desatenta",
        "desorganizado",
        "desorganizada",
        "ansioso",
        "ansiosa",
        "fraco",
        "fraca",
        "não consegue",
        "sem jeito",
        "pouco esforçado",
        "pouco esforçada",
        "esforçado",
        "esforçada",
        "personalidade",
        "perfil psicológico",
        "trauma",
        "medo de",
      ],
    );

    for (const word of NEUTRALITY_BLOCKLIST) {
      assert.throws(() => assertNeutral(word), /recorded events/, `'${word}' judges the person`);
    }
    assert.throws(() => assertNeutral("PREGUIÇOSO"), /recorded events/, "the check ignores case");
    assert.throws(() => assertNeutral("  "), /recorded events/, "an empty label says nothing observable");

    for (const count of habitCounts({ investigations: [], attempts: [], contests: [] })) {
      assert.doesNotThrow(() => assertNeutral(count.label), `'${count.label}' is an observed event`);
    }
    assert.doesNotThrow(() => assertNeutral("primeiras soluções revisadas após crítica"));
  });
});
