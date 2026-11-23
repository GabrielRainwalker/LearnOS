/**
 * S-94 runtime — `/routine` and the widget's next-session line.
 *
 * A small fake Pi host keeps the SQLite store, the data lane command and the
 * widget real. The routine is set through the command, persisted, read back and
 * rendered; the widget line combines the next slot with the due retrievals.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import { nextSlot, type Routine, type Weekday } from "../../src/core/routine.ts";
import type { ExerciseState, Target } from "../../src/core/types.ts";
import { dayKey } from "../../src/core/usage.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

const TZ = "America/Sao_Paulo";
const DAY_SHORT: readonly string[] = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];

interface CommandDefinition {
  description?: string;
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

interface FakeRuntime {
  pi: {
    registerCommand(name: string, definition: CommandDefinition): void;
  };
  store: SqliteLearnerStore;
  session: null;
  refreshUi(ctx: unknown): void;
}

interface RoutineModule {
  register(rt: FakeRuntime): void;
}

interface WidgetModule {
  refreshUi(rt: FakeRuntime, ctx: unknown): void;
}

interface CapturedUi {
  ctx: unknown;
  notifications: string[];
  widgets: string[][];
}

function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learnos-routine-runtime-"));
  return run(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

function fakeRuntime(store: SqliteLearnerStore): {
  rt: FakeRuntime;
  commands: Map<string, CommandDefinition>;
} {
  const commands = new Map<string, CommandDefinition>();
  const rt: FakeRuntime = {
    pi: {
      registerCommand(name, definition) {
        commands.set(name, definition);
      },
    },
    store,
    session: null,
    refreshUi: () => {},
  };
  return { rt, commands };
}

function captureUi(withWidgets = false): CapturedUi {
  const notifications: string[] = [];
  const widgets: string[][] = [];
  return {
    notifications,
    widgets,
    ctx: {
      hasUI: withWidgets,
      cwd: process.cwd(),
      ui: {
        setStatus: () => {},
        setWidget: (_key: string, lines: string[]) => {
          widgets.push([...lines]);
        },
        notify: (message: string) => {
          notifications.push(message);
        },
      },
    },
  };
}

async function loadRoutineCommand(): Promise<RoutineModule> {
  const url = new URL("../../extensions/learning-os/commands/data/routine.ts", import.meta.url).href;
  return (await import(url)) as RoutineModule;
}

async function loadWidget(): Promise<WidgetModule> {
  const url = new URL("../../extensions/learning-os/widget.ts", import.meta.url).href;
  return (await import(url)) as WidgetModule;
}

/** The local date `days` after `from`, staying a date string. */
function addDays(from: string, days: number): string {
  const [year, month, day] = from.split("-").map(Number);
  const shifted = new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1) + days * 24 * 60 * 60 * 1000);
  return shifted.toISOString().slice(0, 10);
}

function weekdayOf(date: string): Weekday {
  return new Date(`${date}T00:00:00.000Z`).getUTCDay() as Weekday;
}

function target(targetId: string): Target {
  return {
    targetId,
    statement: `Alvo ${targetId}`,
    domainId: crystallographyPack.id,
    domainVersion: crystallographyPack.version,
    retention: "fluente",
    requiredSlots: ["closed_production"],
    hiddenCues: [],
    publicParameters: {},
  };
}

/** A closed exercise with a schedule entry already due. */
function dueExercise(sessionId: string, targetId: string, dueAt: string): ExerciseState {
  const bound = target(targetId);
  return {
    sessionId,
    target: bound,
    phase: "ClosedAttempt",
    sourceVisibility: "hidden",
    hintLevel: "none",
    currentItem: { itemId: targetId, publicParameters: {}, kind: "original" },
    attempts: [],
    slots: [],
    violations: [],
    lastDiagnosis: null,
    schedule: { targetId, question: `Revisão de ${targetId}`, dueAt, retrievals: 0, archived: false },
    itemTainted: false,
    retrievalSessionId: null,
    rejectionStreak: 0,
  };
}

const savedTimeZone = process.env["LEARNING_OS_TZ"];

before(() => {
  process.env["LEARNING_OS_TZ"] = TZ;
});

after(() => {
  if (savedTimeZone === undefined) delete process.env["LEARNING_OS_TZ"];
  else process.env["LEARNING_OS_TZ"] = savedTimeZone;
});

describe("S-94 runtime — /routine", () => {
  it("/routine set and /routine exception persist and /routine shows the next slot", async () => {
    await withTempDir(async (dir) => {
      const store = new SqliteLearnerStore(join(dir, "learner.sqlite"));
      try {
        const { rt, commands } = fakeRuntime(store);
        (await loadRoutineCommand()).register(rt);
        const routine = commands.get("routine");
        assert.ok(routine, "/routine is registered in the data lane");

        const ui = captureUi();
        await routine.handler("", ui.ctx);
        assert.match(ui.notifications.at(-1) ?? "", /nenhuma rotina configurada/);

        // Every weekday gets its own slot, set one day at a time.
        for (const day of ["dom", "seg", "ter", "qua", "qui", "sex", "sab"]) {
          await routine.handler(`set ${day} 00:00-23:59 --pausa 10`, ui.ctx);
        }
        const saved = store.getRoutine();
        assert.ok(saved, "the routine is stored");
        assert.equal(saved.timeZone, TZ);
        assert.deepEqual(saved.week[1], [{ start: "00:00", end: "23:59", breakMinutes: 10 }]);
        assert.deepEqual(saved.week[6], [{ start: "00:00", end: "23:59", breakMinutes: 10 }]);

        await routine.handler("clear sab", ui.ctx);
        assert.equal(store.getRoutine()?.week[6], undefined, "a cleared weekday leaves the week");

        // The exception replaces tomorrow only; the other dates stay as set.
        const today = dayKey(new Date().toISOString(), TZ);
        const tomorrow = addDays(today, 1);
        await routine.handler(`exception ${tomorrow} 03:00-04:00`, ui.ctx);
        assert.deepEqual(store.routineExceptions(), [{ date: tomorrow, slots: [{ start: "03:00", end: "04:00" }] }]);
        assert.deepEqual(store.getRoutine()?.week[1], [{ start: "00:00", end: "23:59", breakMinutes: 10 }]);

        const next = nextSlot(store.getRoutine() ?? { week: {}, timeZone: TZ }, store.routineExceptions(), new Date());
        assert.ok(next, "the exception provides the next slot");
        assert.equal(next.date, tomorrow);
        assert.equal(next.slot.start, "03:00");

        await routine.handler("", ui.ctx);
        const shown = ui.notifications.at(-1) ?? "";
        assert.match(shown, /^Rotina \(America\/Sao_Paulo\)$/m);
        assert.match(shown, /^seg {2}00:00-23:59 \(pausa 10\)$/m);
        assert.match(shown, /^sáb {2}—$/m);
        assert.ok(shown.includes(`Exceções a partir de hoje:\n  ${tomorrow}  03:00-04:00`), "the exception is listed");
        assert.equal(
          shown.split("\n").at(-1),
          `próxima sessão: ${DAY_SHORT[weekdayOf(tomorrow)]} ${tomorrow} 03:00`,
          "/routine shows the next slot",
        );
      } finally {
        store.close();
      }
    });
  });

  it("the widget shows the next slot and the due retrievals", async () => {
    await withTempDir(async (dir) => {
      const store = new SqliteLearnerStore(join(dir, "learner.sqlite"));
      try {
        const everyDay: Routine = {
          timeZone: TZ,
          week: {
            0: [{ start: "00:00", end: "23:59" }],
            1: [{ start: "00:00", end: "23:59" }],
            2: [{ start: "00:00", end: "23:59" }],
            3: [{ start: "00:00", end: "23:59" }],
            4: [{ start: "00:00", end: "23:59" }],
            5: [{ start: "00:00", end: "23:59" }],
            6: [{ start: "00:00", end: "23:59" }],
          },
        };
        store.setRoutine(everyDay);

        const now = new Date();
        const dueAt = new Date(now.getTime() - 60 * 60 * 1000).toISOString();
        store.save(dueExercise("routine-a", "routine-target-a", dueAt));
        store.save(dueExercise("routine-b", "routine-target-b", dueAt));

        const { rt } = fakeRuntime(store);
        const ui = captureUi(true);
        (await loadWidget()).refreshUi(rt, ui.ctx);

        const next = nextSlot(everyDay, [], now);
        assert.ok(next, "the every-day routine has a next slot");
        const expected = `próxima sessão: ${DAY_SHORT[weekdayOf(next.date)]} ${next.slot.start} · 2 revisões vencidas`;
        const line = (ui.widgets.at(-1) ?? []).find((entry) => entry.startsWith("próxima sessão:"));
        assert.equal(line, expected, "the widget combines the next slot with the due retrievals");
      } finally {
        store.close();
      }
    });
  });
});
