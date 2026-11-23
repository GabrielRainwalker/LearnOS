/**
 * S-104 runtime — `/exam`: answers recorded with no feedback, report only after
 * submission, and a deadline that closes the simulation.
 *
 * The Pi host is the small fake used by the other runtime tests; the harness,
 * SQLite, the hooks, the adaptive lane and the widget are the real modules. The
 * draw is reconstructed from the target parameters exactly as the command does,
 * so the test never assumes a question order.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { Harness } from "../../src/core/controller.ts";
import { drawQuestions, readExamParameters } from "../../src/core/exam.ts";
import { allowedActions } from "../../src/core/policy.ts";
import type { Target, TutorTurn } from "../../src/core/types.ts";
import { type QuestionBankInput, type QuestionMeta, SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

const SENTINEL_ANSWER = "0,2087 nm";

const BANK: QuestionBankInput = {
  bankId: "concurso-2024",
  origin: "official",
  board: "CEBRASPE",
  year: 2024,
  notice: { title: "Edital 1/2024", rubricIds: ["rub-discursiva"] },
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
      rubricId: "rub-discursiva",
      skills: ["writing"],
    },
  ],
};

interface CommandDefinition {
  description?: string;
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

type HookHandler = (event: unknown, ctx: unknown) => Promise<unknown> | unknown;

interface Paths {
  figuresDir: string;
}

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
  exploring?: { since: string; topic?: string } | null;
  refreshUi(ctx: unknown): void;
}

interface RegisterModule {
  register(rt: FakeRuntime): void;
}

interface AdaptiveModule {
  registerAdaptiveCommands(rt: FakeRuntime): void;
}

interface WidgetModule {
  stateLine(rt: FakeRuntime): string;
}

interface CapturedUi {
  ctx: unknown;
  notifications: string[];
}

interface ContextMessage {
  role: string;
  customType?: string;
  content?: Array<{ type: string; text: string }>;
  details?: unknown;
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

function attachedSession(rt: FakeRuntime): { harness: Harness; target: Target } {
  const session = rt.session as { harness: Harness; target: Target } | null;
  assert.ok(session, "an exercise is attached");
  return session;
}

async function loadModule<T>(path: string): Promise<T> {
  const url = new URL(`../../extensions/learning-os/${path}`, import.meta.url).href;
  return (await import(url)) as T;
}

async function withRuntime(
  run: (context: {
    rt: FakeRuntime;
    commands: Map<string, CommandDefinition>;
    handlers: Map<string, HookHandler[]>;
    ui: CapturedUi;
    widget: WidgetModule;
  }) => Promise<void>,
): Promise<void> {
  const figuresDir = mkdtempSync(join(tmpdir(), "learning-os-s104-figures-"));
  const store = new SqliteLearnerStore(":memory:");
  const evidence = new SqliteEvidenceStore(":memory:");
  evidence.addBank(BANK);

  const commands = new Map<string, CommandDefinition>();
  const handlers = new Map<string, HookHandler[]>();
  const rt: FakeRuntime = {
    pi: {
      registerCommand(name, definition) {
        commands.set(name, definition);
      },
      on(event, handler) {
        const list = handlers.get(event) ?? [];
        list.push(handler);
        handlers.set(event, list);
      },
      sendUserMessage: () => {},
    },
    paths: { figuresDir },
    store,
    evidence,
    session: null,
    exploring: null,
    refreshUi: () => {},
  };

  // The index composition order: hooks, then the adaptive lane.
  (await loadModule<RegisterModule>("hooks.ts")).register(rt);
  (await loadModule<AdaptiveModule>("commands/adaptive/index.ts")).registerAdaptiveCommands(rt);
  const widget = await loadModule<WidgetModule>("widget.ts");
  const ui = captureUi();

  try {
    await run({ rt, commands, handlers, ui, widget });
  } finally {
    store.close();
    evidence.close();
    rmSync(figuresDir, { recursive: true, force: true });
  }
}

function command(commands: Map<string, CommandDefinition>, name: string): CommandDefinition {
  const definition = commands.get(name);
  assert.ok(definition, `/${name} is registered`);
  return definition;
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
  if (question.kind === "discursive") return "O alargamento vem do tamanho finito do cristalito.";
  return SENTINEL_ANSWER;
}

const HINT_TURN: TutorTurn = {
  phase: "Diagnose",
  actionKind: "hint",
  instruction: "Pense na relação entre o ângulo medido e o espaçamento.",
  sourceVisibility: "hidden",
  hintLevel: "H2",
  diagnosis: "sem_execucao",
};

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

describe("S-104 runtime — exam simulation", () => {
  it("during the simulation the tutor receives no answer content and gives no hint or diagnosis", async () => {
    await withRuntime(async ({ rt, commands, handlers, ui, widget }) => {
      await command(commands, "exam").handler("concurso-2024 --n 2 --min 30", ui.ctx);

      const session = attachedSession(rt);
      let snapshot = session.harness.snapshot();
      assert.equal(snapshot.mode, "exam_simulation");
      assert.ok(snapshot.deadlineAt, "the simulation carries a deadline");
      assert.equal(snapshot.submittedAt, null);
      assert.match(widget.stateLine(rt), /^simulado: q 1\/2 · \d{2}:\d{2} restantes$/);

      const order = examOrder(rt);
      assert.equal(order.length, 2);
      const first = order[0];
      assert.ok(first);
      const answer = answerFor(first);

      const transformed = await submitText(handlers, answer, ui.ctx);
      assert.equal(transformed, "[resposta registrada]", "the tutor receives exactly the recorded marker");
      assert.equal(transformed?.includes(answer), false, "the tutor receives no answer content");

      snapshot = session.harness.snapshot();
      assert.equal(snapshot.attempts.length, 1, "the answer was recorded through the harness");
      assert.equal(snapshot.attempts[0]?.production, answer, "the raw answer stays in the attempt");
      assert.match(widget.stateLine(rt), /^simulado: q 2\/2 · \d{2}:\d{2} restantes$/);

      // The mode, not the model, decides: only `stop` is available in Diagnose.
      assert.deepEqual(allowedActions(snapshot.phase, { mode: "exam_simulation", submitted: false }), ["stop"]);
      const refused = session.harness.acceptTurn(HINT_TURN);
      assert.equal(refused.status, "rejected");
      if (refused.status === "rejected") assert.equal(refused.violation.code, "mode_forbids_action");

      // The injected state (with a verification line) never reaches the model
      // during the exam: only the learner's transformed message does.
      const stateMessage: ContextMessage = {
        role: "custom",
        customType: "learning-os-state",
        content: [{ type: "text", text: "last_attempt_verification: failed" }],
      };
      const learnerMessage: ContextMessage = {
        role: "user",
        content: [{ type: "text", text: transformed ?? "" }],
      };
      const visible = await modelMessages(handlers, [learnerMessage, stateMessage], ui.ctx);
      assert.deepEqual(visible, [learnerMessage]);
      assert.equal(JSON.stringify(visible).includes(answer), false);

      // No notification carries a key or a correctness verdict.
      for (const notification of ui.notifications) {
        assert.equal(notification.includes("acerto"), false, "no verdict before submission");
        assert.equal(notification.includes("erro"), false, "no verdict before submission");
      }
    });
  });

  it("submission shows the report scored against the key", async () => {
    await withRuntime(async ({ rt, commands, handlers, ui }) => {
      await command(commands, "exam").handler("concurso-2024 --n 3 --min 30", ui.ctx);
      const session = attachedSession(rt);
      const order = examOrder(rt);
      assert.equal(order.length, 3);

      for (const question of order) {
        const transformed = await submitText(handlers, answerFor(question), ui.ctx);
        assert.equal(transformed, "[resposta registrada]");
      }
      assert.equal(session.harness.snapshot().attempts.length, 3);

      await command(commands, "exam").handler("submit", ui.ctx);

      const report = ui.notifications.at(-1) ?? "";
      assert.match(report, /resultado do simulado/i);
      assert.match(report, /1\/3 respondidas/, "one correct answer out of three answered");
      assert.match(report, /pendentes: 1/, "the discursive answer stays pending for S-105");
      assert.match(report, /não respondidas: 0/);
      assert.equal((report.match(/acerto ✓/g) ?? []).length, 1);
      assert.equal((report.match(/erro ✗/g) ?? []).length, 1);
      assert.match(report, /q-disc · pendente · \d{2}:\d{2}/, "each answer carries the time taken");
      assert.match(report, /tempo total: \d{2}:\d{2}/);

      const submitted = session.harness.snapshot();
      assert.ok(submitted.submittedAt, "submit ends the simulation");
      // Only after the report does the usual review flow open.
      const review = session.harness.acceptTurn(HINT_TURN);
      assert.equal(review.status, "accepted", "help is allowed again after submission");
    });
  });

  it("the deadline submits the session and refuses later answers", async () => {
    await withRuntime(async ({ rt, commands, handlers, ui }) => {
      await command(commands, "exam").handler("concurso-2024 --n 3 --min 0.002", ui.ctx);
      const session = attachedSession(rt);
      assert.equal(session.harness.snapshot().submittedAt, null);

      await delay(300);
      let snapshot = session.harness.snapshot();
      assert.ok(snapshot.submittedAt, "the deadline hands the simulation in without a learner answer");

      const late = await submitText(handlers, SENTINEL_ANSWER, ui.ctx);
      snapshot = session.harness.snapshot();
      assert.equal(snapshot.attempts.length, 0, "a later answer is refused: it is not recorded as an attempt");
      assert.deepEqual(snapshot.slots, []);
      assert.notEqual(late, "[resposta registrada]", "the late answer never becomes a recorded answer");

      await command(commands, "exam").handler("", ui.ctx);
      const report = ui.notifications.at(-1) ?? "";
      assert.match(report, /não respondida/, "the report lists the unanswered questions");
      assert.match(report, /0\/0 respondidas/);
    });
  });
});
