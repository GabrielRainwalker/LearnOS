/**
 * S-119 runtime — every submitted simulation is stored, and `/exam history`
 * and `/exam report` read it back without a model call.
 *
 * The fake host is the same shape the other runtime tests use; the harness,
 * SQLite and the adaptive lane are the real modules. The file-backed learner
 * database is reopened between runs to prove the history survives a restart.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { Harness } from "../../src/core/controller.ts";
import type { Target } from "../../src/core/types.ts";
import { type QuestionBankInput, SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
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
      statement: "Qual é o ângulo de Bragg?",
      kind: "multiple_choice",
      options: ["21,68°", "31,00°"],
      key: "B",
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

interface CapturedUi {
  ctx: unknown;
  notifications: string[];
}

interface RuntimeHandles {
  rt: FakeRuntime;
  commands: Map<string, CommandDefinition>;
  handlers: Map<string, HookHandler[]>;
  ui: CapturedUi;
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
  const figuresDir = mkdtempSync(join(tmpdir(), "learning-os-s119-figures-"));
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

  (await loadModule<RegisterModule>("hooks.ts")).register(rt);
  (await loadModule<AdaptiveModule>("commands/adaptive/index.ts")).registerAdaptiveCommands(rt);
  const ui = captureUi();
  return {
    rt,
    commands,
    handlers,
    ui,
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

describe("S-119 runtime — stored exam results", () => {
  it("/exam submit stores the result and /exam report last shows the same report", async () => {
    await withTempDir("learning-os-s119-submit-", async (dir) => {
      const runtime = await openRuntime(join(dir, "learner.sqlite"));
      try {
        const { rt, commands, handlers, ui } = runtime;
        await command(commands, "exam").handler("concurso-2024 --n 2 --min 30", ui.ctx);

        // Both answers are "A": q-a is correct, q-b is wrong.
        assert.equal(await submitText(handlers, "A", ui.ctx), "[resposta registrada]");
        assert.equal(await submitText(handlers, "A", ui.ctx), "[resposta registrada]");
        await command(commands, "exam").handler("submit", ui.ctx);

        const report = ui.notifications.at(-1) ?? "";
        assert.match(report, /resultado do simulado/i);
        assert.match(report, /1\/2 respondidas/);

        const listed = rt.store.listExamResults();
        assert.equal(listed.length, 1, "submit writes exactly one durable row");
        const summary = listed[0];
        assert.ok(summary);
        const stored = rt.store.getExamResult(summary.examId);
        assert.ok(stored);
        assert.equal(stored.reportText, report, "the stored text is the exact report shown");
        assert.equal(stored.correct, 1);
        assert.equal(stored.total, 2);
        assert.equal(stored.pending, 0);

        await command(commands, "exam").handler("report last", ui.ctx);
        assert.equal(ui.notifications.at(-1), report, "the saved report comes back without the bank or a model");

        await command(commands, "exam").handler(`report ${summary.examId.slice(0, 10)}`, ui.ctx);
        assert.equal(ui.notifications.at(-1), report, "a prefix resolves to the stored exam");
      } finally {
        runtime.close();
      }
    });
  });

  it("a deadline submission also stores the result", async () => {
    await withTempDir("learning-os-s119-deadline-", async (dir) => {
      const runtime = await openRuntime(join(dir, "learner.sqlite"));
      try {
        const { rt, commands, ui } = runtime;
        await command(commands, "exam").handler("concurso-2024 --n 2 --min 0.002", ui.ctx);

        await waitFor(() => rt.store.listExamResults().length === 1);
        const summary = rt.store.listExamResults()[0];
        assert.ok(summary);
        const stored = rt.store.getExamResult(summary.examId);
        assert.ok(stored);
        assert.ok(stored.submittedAt, "the deadline submitted the simulation");
        assert.equal(stored.n, 2);
        assert.equal(stored.total, 0);
        assert.match(stored.reportText, /não respondida/);
      } finally {
        runtime.close();
      }
    });
  });

  it("/exam history lists past simulations after a restart", async () => {
    await withTempDir("learning-os-s119-history-", async (dir) => {
      const path = join(dir, "learner.sqlite");
      const first = await openRuntime(path);
      let examId: string;
      try {
        const { rt, commands, handlers, ui } = first;
        await command(commands, "exam").handler("concurso-2024 --n 2 --min 30", ui.ctx);
        assert.equal(await submitText(handlers, "A", ui.ctx), "[resposta registrada]");
        await command(commands, "exam").handler("submit", ui.ctx);
        const summary = rt.store.listExamResults()[0];
        assert.ok(summary);
        examId = summary.examId;
      } finally {
        first.close();
      }

      const second = await openRuntime(path);
      try {
        const { rt, commands, ui } = second;
        assert.equal(rt.store.listExamResults().length, 1, "the history survived the restart");

        await command(commands, "exam").handler("history", ui.ctx);
        const history = ui.notifications.at(-1) ?? "";
        assert.match(history, /simulados/);
        assert.match(history, /concurso-2024/);
        assert.match(history, /[01]\/1 · pendentes: 0/);
        assert.ok(history.includes(examId.slice(0, 8)), "the line carries the short exam id");

        await command(commands, "exam").handler("report last", ui.ctx);
        const report = ui.notifications.at(-1) ?? "";
        assert.match(report, /resultado do simulado/i, "the report is readable after the restart");
      } finally {
        second.close();
      }
    });
  });
});
