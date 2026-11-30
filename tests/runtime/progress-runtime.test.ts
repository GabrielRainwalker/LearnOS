/**
 * S-70 runtime — `/progress` and `study_status.recurring` show the recurring
 * diagnoses per skill as hypotheses with their evidence, never as labels.
 *
 * The Pi host is a small fake that records the registrations (as in the S-63
 * runtime test); the store, the catalog and `Harness` are real.
 */
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { describe, it } from "node:test";

import { Harness } from "../../src/core/controller.ts";
import { buildExamResult, type ExamResult } from "../../src/core/exam.ts";
import type { Diagnosis, ExerciseState, HintLevel, Target } from "../../src/core/types.ts";
import { loadCatalogSet } from "../../src/packs/catalog.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";
import type { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

interface CommandDefinition {
  description?: string;
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

interface ToolDefinition {
  name: string;
  execute(
    id: string,
    params: Record<string, unknown>,
    signal: undefined,
    onUpdate: undefined,
    ctx: unknown,
  ): Promise<{ content: Array<{ type: string; text?: string }>; details?: Record<string, unknown> }>;
}

interface FakeRuntime {
  pi: {
    registerCommand(name: string, definition: CommandDefinition): void;
    registerTool(definition: ToolDefinition): void;
  };
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: { harness: Harness; target: Target } | null;
  refreshUi(ctx: unknown): void;
}

interface AdaptiveModule {
  registerAdaptiveCommands(rt: FakeRuntime): void;
}

interface StudyStatusModule {
  register(rt: FakeRuntime): void;
}

interface CapturedUi {
  ctx: unknown;
  notifications: string[];
}

interface StudyStatusDetails {
  recurring: Array<{
    skill: string;
    diagnosis: Diagnosis;
    attempts: string[];
    sessions: number;
    lastAt: string;
  }>;
}

const FIRST_TARGET = "ponder-bragg-2theta";
const ARITHMETIC_TARGET = "adicao-tres-grupos";

interface SeedAttempt {
  id: string;
  diagnosis: Diagnosis;
  at: string;
  hintLevel?: HintLevel;
  tainted?: boolean;
}

function catalogTarget(targetId: string): Target {
  const target = loadCatalogSet().targets.find((candidate) => candidate.targetId === targetId);
  assert.ok(target, `${targetId} is in the repository catalogs`);
  return target;
}

/** A stored exercise with closed attempts, as `closedAttemptsForRecurrence` reads them. */
function seeded(sessionId: string, target: Target, attempts: readonly SeedAttempt[]): ExerciseState {
  return {
    sessionId,
    target,
    phase: "Diagnose",
    sourceVisibility: "hidden",
    hintLevel: "none",
    currentItem: { itemId: target.targetId, publicParameters: target.publicParameters, kind: "original" },
    attempts: attempts.map((seed) => ({
      attemptId: seed.id,
      targetId: target.targetId,
      sessionId,
      phase: "ClosedAttempt",
      itemId: target.targetId,
      production: "resposta com a fonte fechada",
      values: {},
      sourceVisibility: "hidden",
      hintLevel: seed.hintLevel ?? "none",
      diagnosis: seed.diagnosis,
      itemTaintedAtProduction: seed.tainted ?? false,
      createdAt: seed.at,
    })),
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

async function loadAdaptive(): Promise<AdaptiveModule> {
  const url = new URL("../../extensions/learning-os/commands/adaptive/index.ts", import.meta.url).href;
  return (await import(url)) as AdaptiveModule;
}

async function loadStudyStatus(): Promise<StudyStatusModule> {
  // Pi provides `typebox` at load time. The runtime suite runs without Pi, so
  // redirect the specifier to a minimal module: only `Type.Object({})` is used
  // at registration, never to validate a call in this test.
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "typebox") {
        return {
          url: `data:text/javascript,${encodeURIComponent("export const Type = { Object: () => ({}) };")}`,
          shortCircuit: true,
        };
      }
      return nextResolve(specifier, context);
    },
  });
  const url = new URL("../../extensions/learning-os/tools/study-status.ts", import.meta.url).href;
  return (await import(url)) as StudyStatusModule;
}

function fakeRuntime(store: SqliteLearnerStore): {
  rt: FakeRuntime;
  commands: Map<string, CommandDefinition>;
  tools: Map<string, ToolDefinition>;
} {
  const commands = new Map<string, CommandDefinition>();
  const tools = new Map<string, ToolDefinition>();
  const rt: FakeRuntime = {
    pi: {
      registerCommand(name, definition) {
        commands.set(name, definition);
      },
      registerTool(definition) {
        tools.set(definition.name, definition);
      },
    },
    store,
    evidence: { getSource: () => undefined, latestApproved: () => null } as unknown as SqliteEvidenceStore,
    session: null,
    refreshUi: () => {},
  };
  return { rt, commands, tools };
}

function command(commands: Map<string, CommandDefinition>, name: string): CommandDefinition {
  const definition = commands.get(name);
  assert.ok(definition, `/${name} is registered`);
  return definition;
}

describe("S-70 runtime — /progress and study_status.recurring", () => {
  it("/progress lists recurrences as hypotheses, never as labels", async () => {
    const store = new SqliteLearnerStore(":memory:");
    try {
      const target = catalogTarget(FIRST_TARGET);
      store.save(seeded("s-1", target, [{ id: "a-1", diagnosis: "sem_execucao", at: "2026-11-19T10:00:00.000Z" }]));
      store.save(seeded("s-2", target, [{ id: "a-2", diagnosis: "sem_execucao", at: "2026-11-19T11:00:00.000Z" }]));
      // Neither an aided nor a tainted attempt is evidence for the count.
      store.save(
        seeded("s-3", target, [
          { id: "a-3", diagnosis: "sem_execucao", at: "2026-11-19T12:00:00.000Z", hintLevel: "H2" },
        ]),
      );
      store.save(
        seeded("s-4", target, [{ id: "a-4", diagnosis: "sem_modelo", at: "2026-11-19T13:00:00.000Z", tainted: true }]),
      );

      const { rt, commands } = fakeRuntime(store);
      const adaptive = await loadAdaptive();
      adaptive.registerAdaptiveCommands(rt);

      const ui = captureUi();
      await command(commands, "progress").handler("", ui.ctx);

      const message = ui.notifications.at(-1) ?? "";
      const lines = message.split("\n").filter(Boolean);
      assert.equal(lines.length, 3, "one line per skill touched by the recurring diagnosis");
      for (const skill of target.skills ?? []) {
        assert.ok(
          lines.includes(`${skill} · sem_execucao · 2 tentativas em 2 sessões (hipótese)`),
          `/${skill} is listed with its evidence`,
        );
      }
      assert.doesNotMatch(message, /sem_modelo/, "the tainted attempt never counts");
      assert.doesNotMatch(message, /você é|você tem dificuldade|dificuldade em/i, "never a label about the learner");
    } finally {
      store.close();
    }
  });

  it("study_status.recurring shows only recurrences on the current target's skills", async () => {
    const store = new SqliteLearnerStore(":memory:");
    try {
      const target = catalogTarget(FIRST_TARGET);
      const arithmetic = catalogTarget(ARITHMETIC_TARGET);

      // Top counts on the current target's skills: four sem_modelo attempts.
      for (let index = 0; index < 4; index++) {
        store.save(
          seeded(`s-modelo-${index}`, target, [
            {
              id: `modelo-${index}`,
              diagnosis: "sem_modelo",
              at: `2026-11-19T1${index}:00:00.000Z`,
            },
          ]),
        );
      }
      store.save(
        seeded("s-execucao-1", target, [
          { id: "execucao-1", diagnosis: "sem_execucao", at: "2026-11-19T10:00:00.000Z" },
        ]),
      );
      store.save(
        seeded("s-execucao-2", target, [
          { id: "execucao-2", diagnosis: "sem_execucao", at: "2026-11-19T11:00:00.000Z" },
        ]),
      );
      store.save(
        seeded("s-acesso-1", target, [{ id: "acesso-1", diagnosis: "sem_acesso", at: "2026-11-19T12:00:00.000Z" }]),
      );
      // A stronger recurrence on an unrelated skill must not leak into the view.
      for (let index = 0; index < 5; index++) {
        store.save(
          seeded(`s-arith-${index}`, arithmetic, [
            {
              id: `arith-${index}`,
              diagnosis: "sem_modelo",
              at: `2026-11-19T1${index}:00:00.000Z`,
            },
          ]),
        );
      }

      const { rt, tools } = fakeRuntime(store);
      const studyStatus = await loadStudyStatus();
      studyStatus.register(rt);
      const harness = Harness.begin(crystallographyPack, store, "current", target);
      rt.session = { harness, target };

      const tool = tools.get("study_status");
      assert.ok(tool, "study_status is registered");
      const result = await tool.execute("call-status", {}, undefined, undefined, captureUi().ctx);
      const details = result.details as unknown as StudyStatusDetails;
      assert.ok(details.recurring, "study_status returns the recurring hypotheses");

      const skills = new Set(target.skills ?? []);
      assert.equal(details.recurring.length, 3, "at most the top three recurrences");
      for (const recurrence of details.recurring) {
        assert.ok(skills.has(recurrence.skill), `${recurrence.skill} belongs to the current target`);
        assert.notEqual(recurrence.skill, "adicao-com-reagrupamento", "an unrelated skill never appears");
      }
      assert.deepEqual(
        new Set(details.recurring.map((entry) => entry.skill)),
        skills,
        "the three top entries are the current target's skills",
      );
      assert.ok(
        details.recurring.every((entry) => entry.diagnosis === "sem_modelo" && entry.attempts.length === 4),
        "the top three are the most frequent recurrences, with their attempts",
      );
    } finally {
      store.close();
    }
  });
});

function submittedExam(examId: string, submittedAt: string): ExamResult {
  return buildExamResult({
    examId,
    bankId: "concurso-2024",
    profileId: null,
    startedAt: submittedAt,
    submittedAt,
    minutes: 30,
    skills: null,
    reportText: "Learning_OS: resultado do simulado",
    questions: [
      {
        questionId: "q-dhkl",
        kind: "multiple_choice",
        skills: ["dhkl-cubic"],
        answer: "A",
        ok: true,
        answeredAt: submittedAt,
      },
      {
        questionId: "q-bragg",
        kind: "multiple_choice",
        skills: ["bragg-law"],
        answer: "B",
        ok: false,
        answeredAt: submittedAt,
      },
    ],
  });
}

describe("S-120 runtime — /progress summarizes stored simulations", () => {
  it("after one submitted simulation /progress shows the per-skill section instead of 'nenhum padrão'", async () => {
    const store = new SqliteLearnerStore(":memory:");
    try {
      store.recordExamResult(submittedExam("exam-s120-one", "2026-11-24T10:10:00.000Z"));

      const { rt, commands } = fakeRuntime(store);
      const adaptive = await loadAdaptive();
      adaptive.registerAdaptiveCommands(rt);

      const ui = captureUi();
      await command(commands, "progress").handler("", ui.ctx);

      const message = ui.notifications.at(-1) ?? "";
      assert.match(message, /Desempenho em simulados por habilidade/, "the performance section comes first");
      assert.match(message, /dhkl-cubic/);
      assert.match(message, /bragg-law/);
      assert.match(message, /Por banco/, "the bank section follows");
      assert.match(message, /concurso-2024/);
      assert.doesNotMatch(message, /nenhum padrão/i, "a stored simulation is never reported as 'nenhum padrão'");
    } finally {
      store.close();
    }
  });

  it("the recurring-diagnosis section is still printed when present", async () => {
    const store = new SqliteLearnerStore(":memory:");
    try {
      const target = catalogTarget(FIRST_TARGET);
      store.recordExamResult(submittedExam("exam-s120-two", "2026-11-24T10:10:00.000Z"));
      store.save(
        seeded("s-recurring-1", target, [
          { id: "recurring-1", diagnosis: "sem_execucao", at: "2026-11-20T10:00:00.000Z" },
        ]),
      );
      store.save(
        seeded("s-recurring-2", target, [
          { id: "recurring-2", diagnosis: "sem_execucao", at: "2026-11-21T10:00:00.000Z" },
        ]),
      );

      const { rt, commands } = fakeRuntime(store);
      const adaptive = await loadAdaptive();
      adaptive.registerAdaptiveCommands(rt);

      const ui = captureUi();
      await command(commands, "progress").handler("", ui.ctx);

      const message = ui.notifications.at(-1) ?? "";
      assert.match(message, /Padrões recorrentes/, "the S-70 hypotheses keep their section");
      const skill = target.skills?.[0];
      assert.ok(skill);
      assert.ok(
        message.includes(`${skill} · sem_execucao · 2 tentativas em 2 sessões (hipótese)`),
        "the recurring line is unchanged and carries its evidence",
      );
      assert.match(message, /Desempenho em simulados por habilidade/, "the performance section is still shown");
    } finally {
      store.close();
    }
  });
});
