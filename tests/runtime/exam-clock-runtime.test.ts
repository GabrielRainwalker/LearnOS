/**
 * S-141 runtime — the terminal simulation clock.
 *
 * The real hooks, adaptive commands, SQLite stores and widget run against the
 * small fake Pi host used by the other runtime tests. The tests drive the
 * ticker directly with a short interval and an injectable clock, so a minute of
 * simulated time costs milliseconds.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, mock } from "node:test";

import type { Harness } from "../../src/core/controller.ts";
import type { Target } from "../../src/core/types.ts";
import { type QuestionBankInput, SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

const BANK: QuestionBankInput = {
  bankId: "banco-clock",
  origin: "official",
  board: "CEBRASPE",
  year: 2024,
  questions: [
    {
      questionId: "q-short",
      statement: "Calcule o espaçamento interplanar de (111) para a = 0,3615 nm.",
      kind: "short_answer",
      key: "0,2087 nm",
      skills: ["dhkl-cubic"],
    },
    {
      questionId: "q-mc",
      statement: "Qual é o espaçamento interplanar de (111)?",
      kind: "multiple_choice",
      options: ["0,2087 nm", "0,1808 nm"],
      key: "A",
      skills: ["dhkl-cubic"],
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
  dueWarnings(remainingMs: number, shown: ReadonlySet<15 | 5>): (15 | 5)[];
}

interface WidgetModule {
  refreshUi(rt: unknown, ctx: unknown): void;
}

interface StatusWrite {
  key: string;
  text: string | undefined;
}

interface Notification {
  message: string;
  level: string | undefined;
}

interface CapturedUi {
  ctx: {
    hasUI: boolean;
    cwd: string;
    ui: {
      setStatus(key: string, text: string | undefined): void;
      setWidget(key: string, lines: readonly string[] | undefined): void;
      notify(message: string, level?: string): void;
    };
  };
  statuses: StatusWrite[];
  widgets: string[][];
  notifications: Notification[];
}

function captureUi(hasUI: boolean): CapturedUi {
  const statuses: StatusWrite[] = [];
  const widgets: string[][] = [];
  const notifications: Notification[] = [];
  return {
    statuses,
    widgets,
    notifications,
    ctx: {
      hasUI,
      cwd: process.cwd(),
      ui: {
        setStatus: (key, text) => {
          statuses.push({ key, text });
        },
        setWidget: (_key, lines) => {
          widgets.push(lines === undefined ? [] : [...lines]);
        },
        notify: (message, level) => {
          notifications.push({ message, level });
        },
      },
    },
  };
}

function attachedSession(rt: FakeRuntime): { harness: Harness; target: Target } {
  const session = rt.session;
  assert.ok(session, "an exercise is attached");
  return session;
}

async function loadModule<T>(path: string): Promise<T> {
  const url = new URL(`../../extensions/learning-os/${path}`, import.meta.url).href;
  return (await import(url)) as T;
}

async function examClock(): Promise<ExamClockModule> {
  return loadModule<ExamClockModule>("exam-clock.ts");
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function withRuntime(
  hasUI: boolean,
  run: (context: {
    rt: FakeRuntime;
    commands: Map<string, CommandDefinition>;
    handlers: Map<string, HookHandler[]>;
    ui: CapturedUi;
  }) => Promise<void>,
): Promise<void> {
  const figuresDir = mkdtempSync(join(tmpdir(), "learning-os-s141-figures-"));
  const store = new SqliteLearnerStore(":memory:");
  const evidence = new SqliteEvidenceStore(":memory:");
  evidence.addBank(BANK);

  const commands = new Map<string, CommandDefinition>();
  const handlers = new Map<string, HookHandler[]>();
  const widget = await loadModule<WidgetModule>("widget.ts");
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
    // The real panel: the ticker preserves the lines `refreshUi` rendered, so
    // the test needs the widget the extension actually ships.
    refreshUi: (ctx) => widget.refreshUi(rt, ctx),
  };

  (await loadModule<RegisterModule>("hooks.ts")).register(rt);
  (await loadModule<AdaptiveModule>("commands/adaptive/index.ts")).registerAdaptiveCommands(rt);
  const ui = captureUi(hasUI);

  try {
    await run({ rt, commands, handlers, ui });
  } finally {
    (await examClock()).stopExamClock();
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

function examDeadline(rt: FakeRuntime): number {
  const session = attachedSession(rt);
  const deadlineAt = session.harness.snapshot().deadlineAt;
  assert.ok(deadlineAt, "the simulation carries a deadline");
  const deadline = Date.parse(deadlineAt);
  assert.ok(Number.isFinite(deadline), "the deadline is a date");
  return deadline;
}

/** A clock that walks one simulated minute per read; deterministic and fast. */
function minuteWalker(from: number): () => Date {
  let current = from;
  return () => {
    current += 60_000;
    return new Date(current);
  };
}

describe("S-141 runtime — the terminal simulation clock", () => {
  it("the status line changes every tick without an answer", async () => {
    await withRuntime(true, async ({ rt, commands, ui }) => {
      await command(commands, "exam").handler("banco-clock --n 2 --min 30", ui.ctx);
      const clock = await examClock();
      clock.stopExamClock();

      const session = attachedSession(rt);
      ui.statuses.length = 0;
      ui.widgets.length = 0;
      clock.startExamClock(rt, ui.ctx, {
        intervalMs: 10,
        now: minuteWalker(examDeadline(rt) - 20 * 60_000),
      });
      await delay(80);
      clock.stopExamClock();

      const texts = ui.statuses.map((write) => write.text ?? "");
      assert.ok(texts.length >= 2, "the clock repainted more than once");
      assert.ok(new Set(texts).size >= 2, "each tick changes the clock");
      for (const text of texts) {
        assert.match(text, /^simulado: q 1\/2 · \d{2}:\d{2} restantes$/);
      }
      const panelHeads = ui.widgets.map((lines) => lines[0] ?? "");
      assert.ok(
        new Set(panelHeads.filter((line) => line.startsWith("simulado: "))).size >= 2,
        "the first panel line follows the clock",
      );
      assert.ok(
        ui.widgets.every((lines) => lines.slice(1).some((line) => line.startsWith("GAP"))),
        "the tick keeps the panel lines it does not own",
      );
      assert.ok(
        ui.widgets.every((lines) => lines.some((line) => line.startsWith("orçamento:"))),
        "the budget line survives a tick",
      );
      assert.equal(session.harness.snapshot().attempts.length, 0, "no answer was needed for the clock to move");
    });
  });

  it("the ticker stops on /exam submit and on session_shutdown", async () => {
    await withRuntime(true, async ({ rt, commands, handlers, ui }) => {
      await command(commands, "exam").handler("banco-clock --n 2 --min 30", ui.ctx);
      const clock = await examClock();
      clock.stopExamClock();
      clock.startExamClock(rt, ui.ctx, { intervalMs: 10 });
      await delay(50);
      assert.ok(ui.statuses.length > 0, "the clock is ticking");

      await command(commands, "exam").handler("submit", ui.ctx);
      const afterSubmit = ui.statuses.length;
      await delay(60);
      assert.equal(ui.statuses.length, afterSubmit, "submission stops the ticker");

      await command(commands, "exam").handler("banco-clock --n 2 --min 30", ui.ctx);
      clock.stopExamClock();
      clock.startExamClock(rt, ui.ctx, { intervalMs: 10 });
      await delay(50);
      const beforeShutdown = ui.statuses.length;
      assert.ok(beforeShutdown > afterSubmit, "the restored clock ticks again");

      for (const handler of handlers.get("session_shutdown") ?? []) await handler({}, ui.ctx);
      const afterShutdown = ui.statuses.length;
      await delay(60);
      assert.equal(ui.statuses.length, afterShutdown, "session_shutdown stops the ticker");
    });
  });

  it("the 15- and 5-minute warnings fire once each", async () => {
    await withRuntime(true, async ({ rt, commands, ui }) => {
      await command(commands, "exam").handler("banco-clock --n 2 --min 30", ui.ctx);
      const clock = await examClock();
      clock.stopExamClock();

      ui.notifications.length = 0;
      let current = examDeadline(rt) - 20 * 60_000;
      const now = () => {
        current += 60_000;
        return new Date(current);
      };
      // Deterministic ticks: fake timers advance the interval and `now` walks
      // one simulated minute per read, so no real time is involved.
      mock.timers.enable({ apis: ["setInterval"] });
      try {
        clock.startExamClock(rt, ui.ctx, { intervalMs: 1_000, now });
        for (let tick = 0; tick < 25; tick++) mock.timers.tick(1_000);
      } finally {
        clock.stopExamClock();
        mock.timers.reset();
      }

      const warnings = ui.notifications.filter((notification) => notification.level === "warning");
      assert.deepEqual(
        warnings.map((notification) => notification.message),
        ["faltam 15 minutos", "faltam 5 minutos"],
        "the 15- and 5-minute warnings fire once each",
      );
    });
  });

  it("a tick never writes to the learner store", async () => {
    await withRuntime(true, async ({ rt, commands, ui }) => {
      await command(commands, "exam").handler("banco-clock --n 2 --min 30", ui.ctx);
      const clock = await examClock();
      clock.stopExamClock();

      const calls: string[] = [];
      const original = rt.store;
      rt.store = new Proxy(original, {
        get(target, property) {
          const value = Reflect.get(target, property, target);
          if (typeof value !== "function") return value;
          return (...args: unknown[]) => {
            calls.push(String(property));
            return (value as (...inner: unknown[]) => unknown).apply(target, args);
          };
        },
      }) as SqliteLearnerStore;

      clock.startExamClock(rt, ui.ctx, { intervalMs: 10 });
      calls.length = 0;
      await delay(80);
      clock.stopExamClock();

      assert.deepEqual(calls, [], "the ticker only reads the in-memory snapshot");
    });
  });

  it("without a UI the ticker does not start", async () => {
    await withRuntime(false, async ({ rt, commands, ui }) => {
      await command(commands, "exam").handler("banco-clock --n 2 --min 30", ui.ctx);
      const clock = await examClock();
      clock.stopExamClock();

      ui.statuses.length = 0;
      clock.startExamClock(rt, ui.ctx, {
        intervalMs: 5,
        now: minuteWalker(examDeadline(rt) - 20 * 60_000),
      });
      await delay(60);
      clock.stopExamClock();

      assert.deepEqual(ui.statuses, [], "no status repaint without a UI");
      assert.deepEqual(ui.widgets, [], "no panel repaint without a UI");
      assert.deepEqual(
        ui.notifications.filter((notification) => notification.level === "warning"),
        [],
        "no warning without a UI",
      );
    });
  });

  it("dueWarnings returns 15 then 5 and nothing twice", async () => {
    const clock = await examClock();
    const none = new Set<15 | 5>();
    assert.deepEqual(clock.dueWarnings(16 * 60_000, none), [], "no warning before 15 minutes");
    assert.deepEqual(clock.dueWarnings(15 * 60_000, none), [15], "15 minutes comes first");
    assert.deepEqual(clock.dueWarnings(10 * 60_000, new Set<15 | 5>([15])), [], "15 is not repeated");
    assert.deepEqual(clock.dueWarnings(5 * 60_000, new Set<15 | 5>([15])), [5], "5 minutes comes next");
    assert.deepEqual(clock.dueWarnings(5 * 60_000, new Set<15 | 5>([15, 5])), [], "5 is not repeated");
    assert.deepEqual(clock.dueWarnings(0, none), [], "nothing is due at the deadline");
  });
});
