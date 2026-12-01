/**
 * S-154 runtime — `/exam --diagnostic` runs the diagnostic training.
 *
 * The diagnostic draws from the same bank as a simulation but stops on a wrong
 * answer: the learner confirms or contests one of the four diagnoses, opens the
 * remediation and answers a different bank question of the same skill. The
 * result is durable with `mode: "diagnostic"` and its gaps, never counted in
 * the simulation averages, and it survives a restart (invariant 6).
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { Harness } from "../../src/core/controller.ts";
import { buildExamResult, readExamParameters } from "../../src/core/exam.ts";
import { DIAGNOSES, type Target } from "../../src/core/types.ts";
import { type QuestionBankInput, SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

/** Every question shares one skill, so any drawn question has a retest partner. */
const BANK: QuestionBankInput = {
  bankId: "concurso-2024",
  origin: "official",
  board: "CEBRASPE",
  year: 2024,
  questions: [
    {
      questionId: "q-a",
      statement: "Qual é o ângulo de Bragg para a reflexão (111)?",
      kind: "multiple_choice",
      options: ["21,68°", "31,00°"],
      key: "A",
      skills: ["bragg-law"],
    },
    {
      questionId: "q-b",
      statement: "Calcule 2θ para a reflexão (200).",
      kind: "multiple_choice",
      options: ["25,30°", "50,60°"],
      key: "A",
      skills: ["bragg-law"],
    },
    {
      questionId: "q-c",
      statement: "Calcule 2θ para a reflexão (220).",
      kind: "multiple_choice",
      options: ["36,20°", "72,40°"],
      key: "A",
      skills: ["bragg-law"],
    },
    {
      questionId: "q-d",
      statement: "Calcule 2θ para a reflexão (311).",
      kind: "multiple_choice",
      options: ["44,00°", "88,00°"],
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
    sendMessage?(message: unknown, options?: unknown): void;
  };
  paths: { figuresDir: string };
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: { harness: Harness; target: Target } | null;
  exploring?: { since: string; topic?: string } | null;
  refreshUi(ctx: unknown): void;
}

interface AdaptiveModule {
  registerAdaptiveCommands(rt: FakeRuntime): void;
}

interface RegisterModule {
  register(rt: FakeRuntime): void;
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
  const figuresDir = mkdtempSync(join(tmpdir(), "learning-os-s154-figures-"));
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
      sendMessage: () => {},
    },
    paths: { figuresDir },
    store,
    evidence,
    session: null,
    exploring: null,
    refreshUi: () => {},
  };

  (await loadModule<RegisterModule>("hooks.ts")).register(rt);
  (await loadModule<RegisterModule>("commands/study-resume.ts")).register(rt);
  (await loadModule<AdaptiveModule>("commands/adaptive/index.ts")).registerAdaptiveCommands(rt);
  return {
    rt,
    commands,
    handlers,
    ui: captureUi(),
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

async function submitText(handlers: Map<string, HookHandler[]>, text: string, ctx: unknown): Promise<string | null> {
  let current = text;
  for (const handler of handlers.get("input") ?? []) {
    const result = (await handler({ text: current }, ctx)) as { action?: string; text?: string } | undefined;
    if (result?.action === "handled") return null;
    if (result?.action === "transform") current = result.text ?? current;
  }
  return current;
}

async function runSessionStart(handlers: Map<string, HookHandler[]>, ctx: unknown): Promise<void> {
  for (const handler of handlers.get("session_start") ?? []) await handler({}, ctx);
}

function attached(rt: FakeRuntime): { harness: Harness; target: Target } {
  const session = rt.session;
  assert.ok(session, "a session is attached");
  return session;
}

function diagnostic(rt: FakeRuntime) {
  const parameters = readExamParameters(attached(rt).target.publicParameters);
  assert.ok(parameters, "the target carries the exam parameters");
  assert.equal(parameters.mode, "diagnostic");
  assert.ok(parameters.diagnostic, "the diagnostic state is persisted");
  return { parameters, diagnostic: parameters.diagnostic };
}

function withTempDir(prefix: string, run: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return run(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

describe("S-154 runtime — diagnostic training", () => {
  it("a diagnostic result is stored with mode diagnostic and its gaps", async () => {
    const handle = await openRuntime(":memory:");
    try {
      const { rt, commands, handlers, ui } = handle;
      await command(commands, "exam").handler("concurso-2024 --n 2 --diagnostic", ui.ctx);

      const snapshot = attached(rt).harness.snapshot();
      assert.equal(snapshot.mode, "diagnostic_training");
      assert.equal(snapshot.deadlineAt, null, "the diagnostic training has no clock");
      const started = diagnostic(rt);
      const missed = started.diagnostic.drawn[0];
      assert.ok(missed);

      // A wrong answer stops the training on that question.
      assert.equal(await submitText(handlers, "B", ui.ctx), null);
      assert.equal(diagnostic(rt).diagnostic.phase, "diagnose");
      assert.match(ui.notifications.at(-1) ?? "", /pausa diagnóstica/);

      await command(commands, "exam").handler("confirm", ui.ctx);
      const confirmed = diagnostic(rt).diagnostic;
      assert.equal(confirmed.phase, "remediate");
      assert.equal(confirmed.gaps.length, 1);
      assert.equal(confirmed.gaps[0]?.questionId, missed);
      assert.equal(confirmed.gaps[0]?.retestQuestionId, null);

      // The remediation opens, then the retest uses another question of the skill.
      await command(commands, "exam").handler("next", ui.ctx);
      const retest = diagnostic(rt).diagnostic;
      assert.equal(retest.phase, "retest");
      assert.ok(retest.current);
      assert.notEqual(retest.current, missed, "the retest is never the missed question");
      assert.equal(retest.gaps[0]?.retestQuestionId, retest.current);

      // The retest is unaided and correct; the draw then continues.
      assert.equal(await submitText(handlers, "A", ui.ctx), null);
      assert.equal(diagnostic(rt).diagnostic.gaps[0]?.retestOk, true);
      const next = diagnostic(rt).diagnostic;
      assert.notEqual(next.current, retest.current);
      assert.equal(await submitText(handlers, "A", ui.ctx), null);

      const result = rt.store.getExamResult(snapshot.sessionId);
      assert.ok(result, "the diagnostic training left its durable row");
      assert.equal(result.mode, "diagnostic");
      assert.equal(result.gaps?.length, 1);
      assert.equal(result.gaps?.[0]?.questionId, missed);
      assert.equal(result.gaps?.[0]?.diagnosis, "sem_execucao");
      assert.equal(result.gaps?.[0]?.retestOk, true);
      assert.match(result.reportText, /treino diagnóstico/i);
    } finally {
      handle.close();
    }
  });

  it("diagnostic results never enter the simulation averages in /progress", async () => {
    const handle = await openRuntime(":memory:");
    try {
      const { rt, commands, ui } = handle;
      const simulation = buildExamResult({
        examId: "exam-simulation",
        bankId: "simulado-2024",
        startedAt: "2026-11-24T10:00:00.000Z",
        submittedAt: "2026-11-24T10:30:00.000Z",
        minutes: 30,
        questions: [
          {
            questionId: "q-sim",
            kind: "multiple_choice",
            skills: ["bragg-law"],
            answer: "A",
            ok: true,
            answeredAt: "2026-11-24T10:01:00.000Z",
          },
        ],
      });
      const training = buildExamResult({
        examId: "diagnostic-training",
        bankId: "treino-2024",
        startedAt: "2026-11-25T10:00:00.000Z",
        submittedAt: "2026-11-25T10:20:00.000Z",
        minutes: 20,
        questions: [
          {
            questionId: "q-diag",
            kind: "multiple_choice",
            skills: ["only-diagnostic-skill"],
            answer: "B",
            ok: false,
            answeredAt: "2026-11-25T10:01:00.000Z",
          },
        ],
        mode: "diagnostic",
        gaps: [
          {
            questionId: "q-diag",
            skill: "only-diagnostic-skill",
            diagnosis: "sem_modelo",
            retestQuestionId: "q-retest",
            retestOk: true,
          },
        ],
      });
      rt.store.recordExamResult(simulation);
      rt.store.recordExamResult(training);

      await command(commands, "progress").handler("", ui.ctx);
      const message = ui.notifications.at(-1) ?? "";
      const apart = message.indexOf("Treino diagnóstico");
      assert.ok(apart >= 0, "diagnostic results have their own section");
      const averages = message.slice(0, apart);
      assert.match(averages, /Desempenho em simulados por habilidade/);
      assert.match(averages, /bragg-law/, "the simulation still contributes to the averages");
      assert.doesNotMatch(averages, /only-diagnostic-skill/, "a diagnostic skill never enters the averages");
      assert.doesNotMatch(averages, /treino-2024/, "a diagnostic bank never enters the averages");
      const diagnostics = message.slice(apart);
      assert.match(diagnostics, /only-diagnostic-skill · sem_modelo/);
      assert.match(diagnostics, /reteste: acertou/);
    } finally {
      handle.close();
    }
  });

  it("the diagnostic training survives a restart", async () => {
    await withTempDir("learning-os-s154-restart-", async (dir) => {
      const path = join(dir, "learner.sqlite");
      const first = await openRuntime(path);
      let sessionId: string;
      let missed: string;
      let drawn: string[];
      try {
        const { rt, commands, handlers, ui } = first;
        await command(commands, "exam").handler("concurso-2024 --n 2 --diagnostic", ui.ctx);
        sessionId = attached(rt).harness.snapshot().sessionId;
        const started = diagnostic(rt);
        drawn = [...started.diagnostic.drawn];
        missed = started.diagnostic.drawn[0] ?? "";
        assert.equal(await submitText(handlers, "B", ui.ctx), null);
        await command(commands, "exam").handler("confirm", ui.ctx);
        assert.equal(diagnostic(rt).diagnostic.phase, "remediate");
      } finally {
        first.close();
      }

      const second = await openRuntime(path);
      try {
        const { rt, handlers, ui } = second;
        await runSessionStart(handlers, ui.ctx);

        const session = attached(rt);
        const snapshot = session.harness.snapshot();
        assert.equal(snapshot.mode, "diagnostic_training", "the diagnostic mode comes back");
        assert.equal(snapshot.sessionId, sessionId, "the same stored session comes back");
        const resumed = diagnostic(rt).diagnostic;
        assert.deepEqual(resumed.drawn, drawn, "the draw is reconstructed exactly");
        assert.equal(resumed.phase, "remediate");
        assert.equal(resumed.gaps.length, 1);
        assert.equal(resumed.gaps[0]?.questionId, missed);
        assert.ok(ui.notifications.some((message) => message.includes("treino diagnóstico retomado")));

        // The training continues from the saved phase.
        await command(second.commands, "exam").handler("next", ui.ctx);
        const retest = diagnostic(rt).diagnostic;
        assert.equal(retest.phase, "retest");
        assert.notEqual(retest.current, missed);
      } finally {
        second.close();
      }
    });
  });

  it("the diagnosis is one of the four diagnoses", async () => {
    const handle = await openRuntime(":memory:");
    try {
      const { rt, commands, handlers, ui } = handle;
      await command(commands, "exam").handler("concurso-2024 --n 1 --diagnostic", ui.ctx);
      const missed = diagnostic(rt).diagnostic.drawn[0];
      assert.ok(missed);
      assert.equal(await submitText(handlers, "B", ui.ctx), null);
      assert.equal(diagnostic(rt).diagnostic.phase, "diagnose");

      await command(commands, "exam").handler("contest sem_invencao", ui.ctx);
      assert.match(ui.notifications.at(-1) ?? "", /diagnóstico inválido/);
      assert.equal(diagnostic(rt).diagnostic.gaps.length, 0, "an invalid diagnosis is never recorded");

      await command(commands, "exam").handler("contest sem_selecao", ui.ctx);
      const confirmed = diagnostic(rt).diagnostic;
      assert.equal(confirmed.phase, "remediate");
      assert.equal(confirmed.gaps.length, 1);
      assert.ok(DIAGNOSES.includes(confirmed.gaps[0]?.diagnosis as (typeof DIAGNOSES)[number]));
      assert.equal(confirmed.gaps[0]?.diagnosis, "sem_selecao");

      await command(commands, "exam").handler("submit", ui.ctx);
      const result = rt.store.getExamResult(attached(rt).harness.snapshot().sessionId);
      assert.ok(result);
      assert.ok(result.gaps?.every((gap) => DIAGNOSES.includes(gap.diagnosis)));
      assert.equal(result.gaps?.[0]?.diagnosis, "sem_selecao");
    } finally {
      handle.close();
    }
  });
});
