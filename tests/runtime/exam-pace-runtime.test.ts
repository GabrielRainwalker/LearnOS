/**
 * S-168 runtime — the pace in a simulation report and the diagnostic exception.
 *
 * The real hooks, adaptive commands and SQLite stores run against the small fake
 * Pi host used by the other runtime tests. The report comes from `/exam submit`
 * after two answers; the diagnostic training owns no clock, so it can never
 * raise the live pace warning.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { Harness } from "../../src/core/controller.ts";
import type { ExamProfile } from "../../src/core/exam.ts";
import type { Target } from "../../src/core/types.ts";
import { type QuestionBankInput, SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

const PROFILE: ExamProfile = {
  profileId: "concurso-pace",
  title: "Concurso — ritmo 2026",
  board: "CEBRASPE",
  year: 2026,
  durationMinutes: 30,
  optionsPerQuestion: 5,
  sections: [{ id: "objetiva", label: "Objetivas", kind: "multiple_choice", count: 2, skills: ["redes"] }],
  knowledge: [{ skill: "redes", label: "Redes" }],
};

const BANK: QuestionBankInput = {
  bankId: "concurso-pace-bank",
  origin: "official",
  board: "CEBRASPE",
  year: 2026,
  profileId: PROFILE.profileId,
  questions: [
    {
      questionId: "q-pace-1",
      statement: "Questão de ritmo 1.",
      kind: "multiple_choice",
      options: ["1", "2", "3", "4", "5"],
      key: "A",
      skills: ["redes"],
    },
    {
      questionId: "q-pace-2",
      statement: "Questão de ritmo 2.",
      kind: "multiple_choice",
      options: ["1", "2", "3", "4", "5"],
      key: "B",
      skills: ["redes"],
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
    getThinkingLevel(): string;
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

interface ExamClockModule {
  startExamClock(rt: FakeRuntime, ctx: unknown, opts?: { intervalMs?: number; now?: () => Date }): void;
  stopExamClock(): void;
}

interface CapturedUi {
  ctx: unknown;
  notifications: string[];
}

function captureUi(): CapturedUi {
  const notifications: string[] = [];
  return {
    notifications,
    ctx: {
      hasUI: true,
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

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function withRuntime(
  run: (context: {
    rt: FakeRuntime;
    commands: Map<string, CommandDefinition>;
    handlers: Map<string, HookHandler[]>;
    ui: CapturedUi;
  }) => Promise<void>,
): Promise<void> {
  const figuresDir = mkdtempSync(join(tmpdir(), "learning-os-s168-figures-"));
  const store = new SqliteLearnerStore(":memory:");
  const evidence = new SqliteEvidenceStore(":memory:");
  const commands = new Map<string, CommandDefinition>();
  const handlers = new Map<string, HookHandler[]>();

  evidence.addProfile(PROFILE);
  evidence.addBank(BANK);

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
      getThinkingLevel: () => "off",
    },
    paths: { figuresDir },
    store,
    evidence,
    session: null,
    exploring: null,
    refreshUi: () => {},
  };
  const ui = captureUi();

  (await loadModule<RegisterModule>("hooks.ts")).register(rt);
  (await loadModule<AdaptiveModule>("commands/adaptive/index.ts")).registerAdaptiveCommands(rt);

  try {
    await run({ rt, commands, handlers, ui });
  } finally {
    (await loadModule<ExamClockModule>("exam-clock.ts")).stopExamClock();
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

async function submitText(handlers: Map<string, HookHandler[]>, text: string, ctx: unknown): Promise<void> {
  let current = text;
  for (const handler of handlers.get("input") ?? []) {
    const result = (await handler({ text: current }, ctx)) as { action?: string; text?: string } | undefined;
    if (result?.action === "handled") return;
    if (result?.action === "transform") current = result.text ?? current;
  }
}

/** A clock that walks one simulated minute per read; deterministic and fast. */
function minuteWalker(from: number): () => Date {
  let current = from;
  return () => {
    current += 60_000;
    return new Date(current);
  };
}

describe("S-168 runtime — pace in the simulation", () => {
  it("the submit report shows time per section and the slowest questions", async () => {
    await withRuntime(async ({ commands, handlers, ui }) => {
      await command(commands, "exam").handler("--profile concurso-pace --min 5", ui.ctx);
      await submitText(handlers, "A", ui.ctx);
      await submitText(handlers, "A", ui.ctx);
      await command(commands, "exam").handler("submit", ui.ctx);

      const report = ui.notifications.find((message) => message.includes("resultado do simulado"));
      assert.ok(report, "the submit report is shown");
      assert.match(report, /Tempo por seção:/, "where the time went is in the report");
      assert.match(
        report,
        /objetiva · \d{2}:\d{2} \(\d+%\) · ideal \d+%/,
        "the section keeps its time and ideal share",
      );
      assert.match(report, /Mais lentas:/);
      assert.match(report, /1\. q-pace-\d · \d{2}:\d{2} · (acerto|erro)/, "the slowest question carries outcome");
      assert.match(report, /Ritmo: (rápidas|normais|lentas): /, "accuracy by speed bucket");
    });
  });

  it("diagnostic training shows no pace warning", async () => {
    await withRuntime(async ({ rt, commands, ui }) => {
      await command(commands, "exam").handler("--profile concurso-pace --diagnostic", ui.ctx);
      assert.equal(rt.session?.harness.snapshot().mode, "diagnostic_training");
      const deadlineAt = rt.session?.harness.snapshot().deadlineAt;
      assert.equal(deadlineAt, null, "the diagnostic training has no clock");

      const clock = await loadModule<ExamClockModule>("exam-clock.ts");
      ui.notifications.length = 0;
      clock.startExamClock(rt, ui.ctx, {
        intervalMs: 5,
        now: minuteWalker(Date.now() + 60 * 60_000),
      });
      await delay(60);
      clock.stopExamClock();

      assert.ok(
        ui.notifications.every((message) => !message.includes("No ritmo atual")),
        "without a clock there is no projection to warn about",
      );
      assert.ok(
        ui.notifications.every((message) => !message.startsWith("ritmo:")),
        "and no pace line",
      );
    });
  });
});
