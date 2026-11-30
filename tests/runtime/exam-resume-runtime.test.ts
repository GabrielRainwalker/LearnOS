/**
 * S-121 runtime — an interrupted simulation survives a restart.
 *
 * The Pi host is the small fake used by the other runtime tests; the harness,
 * SQLite, the hooks, the adaptive lane and the widget are the real modules. The
 * learner database is file-backed and reopened between runs, exactly as after
 * closing and starting Pi again. The draw is reconstructed from the target
 * parameters, so none of these tests assumes a question order.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { Harness } from "../../src/core/controller.ts";
import { drawQuestions, readExamParameters } from "../../src/core/exam.ts";
import type { Target } from "../../src/core/types.ts";
import { type QuestionBankInput, type QuestionMeta, SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

const BANK: QuestionBankInput = {
  bankId: "concurso-2024",
  origin: "official",
  board: "CEBRASPE",
  year: 2024,
  questions: [
    {
      questionId: "q-a",
      statement: "Qual é o espaçamento interplanar de (111)?",
      kind: "multiple_choice",
      options: ["0,2087 nm", "0,1808 nm"],
      key: "A",
      skills: ["dhkl-cubic"],
    },
    {
      questionId: "q-b",
      statement: "Qual é o ângulo de Bragg para a reflexão (111)?",
      kind: "multiple_choice",
      options: ["21,68°", "31,00°"],
      key: "B",
      skills: ["bragg-law"],
    },
    {
      questionId: "q-c",
      statement: "Qual é a ordem de reflexão usada no cálculo?",
      kind: "multiple_choice",
      options: ["1", "2"],
      key: "A",
      skills: ["bragg-law"],
    },
  ],
};

interface CommandDefinition {
  description?: string;
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

type HookHandler = (event: unknown, ctx: unknown) => Promise<unknown> | unknown;

interface FakeRuntime {
  pi: {
    registerCommand(name: string, definition: CommandDefinition): void;
    on(event: string, handler: HookHandler): void;
    sendUserMessage(text: string): void;
  };
  paths: { figuresDir: string };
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

interface RuntimeHandles {
  rt: FakeRuntime;
  commands: Map<string, CommandDefinition>;
  handlers: Map<string, HookHandler[]>;
  ui: CapturedUi;
  widget: WidgetModule;
  close(): void;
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

async function loadModule<T>(path: string): Promise<T> {
  const url = new URL(`../../extensions/learning-os/${path}`, import.meta.url).href;
  return (await import(url)) as T;
}

async function openRuntime(path: string): Promise<RuntimeHandles> {
  const figuresDir = mkdtempSync(join(tmpdir(), "learning-os-s121-figures-"));
  const store = new SqliteLearnerStore(path);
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

  // The index composition order: hooks, the root resume command, adaptive last.
  (await loadModule<RegisterModule>("hooks.ts")).register(rt);
  (await loadModule<RegisterModule>("commands/study-resume.ts")).register(rt);
  (await loadModule<AdaptiveModule>("commands/adaptive/index.ts")).registerAdaptiveCommands(rt);
  const widget = await loadModule<WidgetModule>("widget.ts");
  const ui = captureUi();
  return {
    rt,
    commands,
    handlers,
    ui,
    widget,
    close() {
      store.close();
      evidence.close();
      rmSync(figuresDir, { recursive: true, force: true });
    },
  };
}

function command(commands: Map<string, CommandDefinition>, name: string): CommandDefinition {
  const definition = commands.get(name);
  assert.ok(definition, `/${name} is registered`);
  return definition;
}

function attachedSession(rt: FakeRuntime): { harness: Harness; target: Target } {
  const session = rt.session;
  assert.ok(session, "an exercise is attached");
  return session;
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

async function runSessionStart(handlers: Map<string, HookHandler[]>, ctx: unknown): Promise<void> {
  for (const handler of handlers.get("session_start") ?? []) await handler({}, ctx);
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

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function waitFor(predicate: () => boolean, timeoutMs = 4_000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error("timed out waiting for the exam result");
    await delay(25);
  }
}

function withTempDir(prefix: string, run: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return run(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

describe("S-121 runtime — an interrupted simulation resumes", () => {
  it("after a restart the same simulation continues at the next unanswered question", async () => {
    await withTempDir("learning-os-s121-resume-", async (dir) => {
      const path = join(dir, "learner.sqlite");
      const first = await openRuntime(path);
      let order: QuestionMeta[];
      let deadlineAt: string | null | undefined;
      let sessionId: string;
      try {
        const { rt, commands, handlers, ui } = first;
        await command(commands, "exam").handler("concurso-2024 --n 3 --min 30", ui.ctx);

        const snapshot = attachedSession(rt).harness.snapshot();
        deadlineAt = snapshot.deadlineAt;
        sessionId = snapshot.sessionId;
        order = examOrder(rt);
        assert.equal(order.length, 3);

        const firstAnswer = "A";
        assert.equal(await submitText(handlers, firstAnswer, ui.ctx), "[resposta registrada]");
        assert.equal(attachedSession(rt).harness.snapshot().attempts.length, 1);
      } finally {
        first.close();
      }

      const second = await openRuntime(path);
      try {
        const { rt, handlers, ui, widget } = second;
        await runSessionStart(handlers, ui.ctx);

        const session = attachedSession(rt);
        const resumed = session.harness.snapshot();
        assert.equal(resumed.mode, "exam_simulation");
        assert.equal(resumed.sessionId, sessionId, "the same stored session comes back");
        assert.equal(resumed.attempts.length, 1, "the recorded answer survived");
        assert.equal(resumed.submittedAt, null, "the simulation is still running");
        assert.equal(resumed.deadlineAt, deadlineAt, "the same clock keeps running");

        // The same seed still draws the same questions.
        assert.deepEqual(examOrder(rt), order, "the draw is reconstructed exactly");

        const notice = ui.notifications.find((message) => message.includes("simulado retomado")) ?? "";
        assert.match(notice, /simulado retomado: q 2\/3 · \d{2}:\d{2} restantes/);
        assert.ok(notice.includes(order[1]?.statement ?? ""), "the current question follows the resume line");
        assert.match(widget.stateLine(rt), /^simulado: q 2\/3 · \d{2}:\d{2} restantes$/);

        // The next answer is captured again and lands on the next question.
        assert.equal(await submitText(handlers, "B", ui.ctx), "[resposta registrada]");
        const continued = session.harness.snapshot();
        assert.equal(continued.attempts.length, 2);
        assert.equal(continued.attempts[1]?.production, "B");
      } finally {
        second.close();
      }
    });
  });

  it("after a restart the tutor still receives only the recorded marker", async () => {
    await withTempDir("learning-os-s121-marker-", async (dir) => {
      const path = join(dir, "learner.sqlite");
      const first = await openRuntime(path);
      try {
        const { commands, handlers, ui } = first;
        await command(commands, "exam").handler("concurso-2024 --n 2 --min 30", ui.ctx);
        assert.equal(await submitText(handlers, "A", ui.ctx), "[resposta registrada]");
      } finally {
        first.close();
      }

      const second = await openRuntime(path);
      try {
        const { rt, commands, handlers, ui } = second;
        // `/study-resume` reattaches the stored exercise; the exam restores its
        // capture hooks, clock and question through `rt.refreshUi`.
        await command(commands, "study-resume").handler("", ui.ctx);
        assert.equal(attachedSession(rt).harness.snapshot().attempts.length, 1);
        assert.ok(ui.notifications.some((message) => message.includes("simulado retomado")));

        const answer = "B) 2θ = 41,36°";
        const transformed = await submitText(handlers, answer, ui.ctx);
        assert.equal(transformed, "[resposta registrada]", "the tutor receives exactly the recorded marker");
        assert.equal(transformed?.includes(answer), false, "the tutor receives no answer content");
        assert.equal(attachedSession(rt).harness.snapshot().attempts[1]?.production, answer);

        const stateMessage: ContextMessage = {
          role: "custom",
          customType: "learning-os-state",
          content: [{ type: "text", text: "last_attempt_verification: ok" }],
        };
        const learnerMessage: ContextMessage = {
          role: "user",
          content: [{ type: "text", text: transformed ?? "" }],
        };
        const visible = await modelMessages(handlers, [learnerMessage, stateMessage], ui.ctx);
        assert.deepEqual(visible, [learnerMessage]);
        assert.equal(JSON.stringify(visible).includes(answer), false);
      } finally {
        second.close();
      }
    });
  });

  it("a deadline that passed while closed submits on restore and stores the result", async () => {
    await withTempDir("learning-os-s121-deadline-", async (dir) => {
      const path = join(dir, "learner.sqlite");
      const first = await openRuntime(path);
      let sessionId: string;
      let deadlineAt: string;
      try {
        const { rt, commands, ui } = first;
        await command(commands, "exam").handler("concurso-2024 --n 2 --min 30", ui.ctx);
        const latest = rt.store.listExercises(1)[0];
        assert.ok(latest, "the simulation is stored");
        sessionId = latest.sessionId;
        const stored = rt.store.load(sessionId);
        assert.ok(stored);

        // The simulation was closed while it ran; its deadline elapsed with Pi
        // closed, so the stored deadline is now in the past.
        deadlineAt = new Date(Date.now() - 60_000).toISOString();
        rt.store.save({ ...stored, deadlineAt });
      } finally {
        first.close();
      }

      const second = await openRuntime(path);
      try {
        const { rt, commands, ui } = second;
        // A bare `/exam` restores the stored simulation first.
        await command(commands, "exam").handler("", ui.ctx);

        await waitFor(() => rt.store.listExamResults().length === 1);
        const result = rt.store.getExamResult(sessionId);
        assert.ok(result, "the submitted simulation left its durable row");
        assert.equal(result.submittedAt, deadlineAt, "the result keeps the deadline as its closing time");
        assert.equal(result.total, 0, "no answer was recorded after the deadline");
        assert.match(result.reportText, /não respondida/);
        assert.ok(
          ui.notifications.some((message) => message.includes("enquanto o Pi estava fechado")),
          "the learner is told the time ran out while Pi was closed",
        );
      } finally {
        second.close();
      }
    });
  });
});
