/**
 * S-147 runtime — `/hoje`.
 *
 * The command records one ordinary S-94 routine exception for today's local
 * date and nothing else: no new table, no change to the week and no change to
 * tomorrow. With no argument it shows the same plan the Início area shows.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import { type Routine, slotsOn, type Weekday } from "../../src/core/routine.ts";
import { dayKey } from "../../src/core/usage.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { ensureProfile, type ProfilePaths, profilePaths } from "../../src/state/profiles.ts";

const TZ = "America/Sao_Paulo";

interface CommandDefinition {
  description?: string;
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

interface FakeRuntime {
  pi: {
    registerCommand(name: string, definition: CommandDefinition): void;
  };
  paths: ProfilePaths;
  store: SqliteLearnerStore;
  evidence: { listProfiles(): never[] };
  session: null;
  refreshUi(ctx: unknown): void;
}

interface TodayModule {
  register(rt: FakeRuntime): void;
}

interface CapturedUi {
  ctx: unknown;
  notifications: string[];
}

function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learnos-today-runtime-"));
  return run(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

function fakeRuntime(
  store: SqliteLearnerStore,
  dir: string,
): {
  rt: FakeRuntime;
  commands: Map<string, CommandDefinition>;
} {
  const commands = new Map<string, CommandDefinition>();
  const paths = profilePaths(dir, "default");
  ensureProfile(paths);
  const rt: FakeRuntime = {
    pi: {
      registerCommand(name, definition) {
        commands.set(name, definition);
      },
    },
    paths,
    store,
    evidence: { listProfiles: () => [] },
    session: null,
    refreshUi: () => {},
  };
  return { rt, commands };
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

async function loadTodayCommand(): Promise<TodayModule> {
  const url = new URL("../../extensions/learning-os/commands/data/today.ts", import.meta.url).href;
  return (await import(url)) as TodayModule;
}

function clockMinutes(clock: string): number {
  const [hour, minute] = clock.split(":").map(Number);
  return (hour ?? 0) * 60 + (minute ?? 0);
}

/** The local minutes-of-day of an instant in the test time zone. */
function localMinute(now: Date): number {
  const parts = new Map(
    new Intl.DateTimeFormat("en-US", {
      timeZone: TZ,
      hourCycle: "h23",
      hour: "2-digit",
      minute: "2-digit",
    })
      .formatToParts(now)
      .map((part) => [part.type, part.value]),
  );
  return Number(parts.get("hour")) * 60 + Number(parts.get("minute"));
}

function addDays(from: string, days: number): string {
  const [year, month, day] = from.split("-").map(Number);
  const shifted = new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1) + days * 24 * 60 * 60 * 1000);
  return shifted.toISOString().slice(0, 10);
}

function weekdayOf(date: string): Weekday {
  return new Date(`${date}T00:00:00.000Z`).getUTCDay() as Weekday;
}

const savedTimeZone = process.env["LEARNING_OS_TZ"];

before(() => {
  process.env["LEARNING_OS_TZ"] = TZ;
});

after(() => {
  if (savedTimeZone === undefined) delete process.env["LEARNING_OS_TZ"];
  else process.env["LEARNING_OS_TZ"] = savedTimeZone;
});

function routineWithTomorrow(today: string, tomorrow: string): Routine {
  return {
    timeZone: TZ,
    week: {
      [weekdayOf(today)]: [{ start: "08:00", end: "09:00" }],
      [weekdayOf(tomorrow)]: [{ start: "10:00", end: "11:00" }],
    },
  };
}

describe("S-147 runtime — /hoje", () => {
  it("/hoje 30min writes a one-day exception starting now", async () => {
    await withTempDir(async (dir) => {
      const store = new SqliteLearnerStore(join(dir, "learner.sqlite"));
      try {
        const { rt, commands } = fakeRuntime(store, dir);
        (await loadTodayCommand()).register(rt);
        const hoje = commands.get("hoje");
        assert.ok(hoje, "/hoje is registered in the data lane");

        const ui = captureUi();
        const before = new Date();
        const today = dayKey(before.toISOString(), TZ);
        const nowMinute = localMinute(before);

        await hoje.handler("30min", ui.ctx);

        const exceptions = store.routineExceptions();
        assert.equal(exceptions.length, 1, "one exception, for today only");
        const entry = exceptions[0];
        assert.ok(entry);
        assert.equal(entry.date, today);
        assert.equal(entry.slots.length, 1);
        const slot = entry.slots[0];
        assert.ok(slot);

        const start = clockMinutes(slot.start);
        const end = clockMinutes(slot.end);
        assert.equal(start % 5, 0, "the start is rounded to the next five minutes");
        assert.ok(start >= nowMinute - 1, "the slot starts now or in the next five minutes");
        assert.ok(start - nowMinute <= 5);
        assert.equal(end - start, Math.min(30, 23 * 60 + 59 - start), "the slot lasts 30 minutes (clamped to today)");
        assert.match(ui.notifications.at(-1) ?? "", /Hoje/);

        // With no argument the command shows the plan; it writes nothing new.
        const written = exceptions;
        await hoje.handler("", ui.ctx);
        assert.match(ui.notifications.at(-1) ?? "", /^Hoje/m);
        assert.deepEqual(store.routineExceptions(), written);
      } finally {
        store.close();
      }
    });
  });

  it("/hoje off writes a none exception for today only", async () => {
    await withTempDir(async (dir) => {
      const store = new SqliteLearnerStore(join(dir, "learner.sqlite"));
      try {
        const { rt, commands } = fakeRuntime(store, dir);
        (await loadTodayCommand()).register(rt);
        const hoje = commands.get("hoje");
        assert.ok(hoje);

        const today = dayKey(new Date().toISOString(), TZ);
        const tomorrow = addDays(today, 1);
        const routine = routineWithTomorrow(today, tomorrow);
        store.setRoutine(routine);

        const ui = captureUi();
        await hoje.handler("off", ui.ctx);

        assert.deepEqual(store.routineExceptions(), [{ date: today, slots: [] }], "today is marked as no study");
        assert.deepEqual(
          slotsOn(routine, store.routineExceptions(), tomorrow),
          [{ start: "10:00", end: "11:00" }],
          "the week still provides tomorrow's slot",
        );
      } finally {
        store.close();
      }
    });
  });

  it("tomorrow's slots are unchanged after /hoje", async () => {
    await withTempDir(async (dir) => {
      const store = new SqliteLearnerStore(join(dir, "learner.sqlite"));
      try {
        const { rt, commands } = fakeRuntime(store, dir);
        (await loadTodayCommand()).register(rt);
        const hoje = commands.get("hoje");
        assert.ok(hoje);

        const today = dayKey(new Date().toISOString(), TZ);
        const tomorrow = addDays(today, 1);
        const routine = routineWithTomorrow(today, tomorrow);
        store.setRoutine(routine);

        const ui = captureUi();
        await hoje.handler("30min", ui.ctx);

        assert.deepEqual(
          slotsOn(routine, store.routineExceptions(), tomorrow),
          [{ start: "10:00", end: "11:00" }],
          "tomorrow is still the week's slot, not the exception",
        );
        assert.deepEqual(store.getRoutine(), routine, "the stored week itself never changes");
      } finally {
        store.close();
      }
    });
  });
});
