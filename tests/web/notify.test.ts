/**
 * S-167 — browser notifications are display only.
 *
 * These tests drive the plain ES module with a fake clock and fake timers, in
 * the same style as the other web tests. They prove the two rules the spec
 * names: no permission, no notification; one notification per routine slot and
 * nothing while a simulation is active.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

interface ReminderNotice {
  key: string;
  kind: "slot" | "review";
  at: number;
  title: string;
  body: string;
}

interface Scheduler {
  start(): number;
  stop(): void;
  fire(notice: ReminderNotice): boolean;
  delivered: Set<string>;
  pending(): number;
}

interface NotifyModule {
  buildReminders(input: {
    date: string;
    timeZone: string;
    slots?: { start: string; end: string }[];
    dueCount?: number;
    now: number;
  }): ReminderNotice[];
  createReminderScheduler(options: {
    permission: string;
    notices: ReminderNotice[];
    isSimulation?: () => boolean;
    notify?: (notice: ReminderNotice) => void;
    now?: () => number;
    setTimer?: (callback: () => void, delay: number) => number;
    clearTimer?: (id: number) => void;
  }): Scheduler;
}

const NOTIFY_URL = new URL("../../web/public/notify.js", import.meta.url).href;

async function loadNotify(): Promise<NotifyModule> {
  return (await import(NOTIFY_URL)) as NotifyModule;
}

function fakeTimers(): {
  setTimer(callback: () => void, delay: number): number;
  clearTimer(id: number): void;
  delays: number[];
  run(index: number): void;
  pending(): number;
} {
  const timers: { id: number; callback: () => void; delay: number }[] = [];
  let nextId = 1;
  const delays: number[] = [];
  return {
    setTimer(callback, delay) {
      const id = nextId;
      nextId += 1;
      delays.push(delay);
      timers.push({ id, callback, delay });
      return id;
    },
    clearTimer(id) {
      const index = timers.findIndex((timer) => timer.id === id);
      if (index >= 0) timers.splice(index, 1);
    },
    delays,
    run(index) {
      const timer = timers[index];
      assert.ok(timer !== undefined, `missing timer ${index}`);
      timers.splice(index, 1);
      timer.callback();
    },
    pending() {
      return timers.length;
    },
  };
}

describe("S-167 browser reminders", () => {
  it("no notification without permission", async () => {
    const notify = await loadNotify();
    const timers = fakeTimers();
    const delivered: ReminderNotice[] = [];
    const notices = notify.buildReminders({
      date: "2026-12-02",
      timeZone: "UTC",
      slots: [{ start: "19:00", end: "20:00" }],
      dueCount: 1,
      now: Date.parse("2026-12-02T18:00:00.000Z"),
    });

    for (const permission of ["default", "denied", "unsupported"]) {
      const scheduler = notify.createReminderScheduler({
        permission,
        notices,
        notify: (notice) => delivered.push(notice),
        now: () => Date.parse("2026-12-02T18:00:00.000Z"),
        setTimer: timers.setTimer,
        clearTimer: timers.clearTimer,
      });

      assert.equal(scheduler.start(), 0, `permission '${permission}' schedules nothing`);
      assert.equal(scheduler.delivered.size, 0);
    }

    assert.equal(timers.pending(), 0, "no timer is created without permission");
    assert.deepEqual(delivered, [], "nothing is displayed");
  });

  it("one notification per routine slot and none during a simulation", async () => {
    const notify = await loadNotify();
    const timers = fakeTimers();
    const delivered: ReminderNotice[] = [];
    let simulation = false;

    const notices = notify.buildReminders({
      date: "2026-12-02",
      timeZone: "UTC",
      slots: [
        { start: "19:00", end: "20:00" },
        { start: "20:00", end: "21:00" },
        { start: "21:00", end: "22:00" },
      ],
      dueCount: 0,
      now: Date.parse("2026-12-02T18:00:00.000Z"),
    });
    assert.equal(notices.length, 3, "one notice per routine slot");

    const scheduler = notify.createReminderScheduler({
      permission: "granted",
      notices,
      isSimulation: () => simulation,
      notify: (notice) => delivered.push(notice),
      now: () => Date.parse("2026-12-02T18:00:00.000Z"),
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });

    assert.equal(scheduler.start(), 3);

    timers.run(0);
    scheduler.fire(notices[0] as ReminderNotice);
    assert.equal(delivered.length, 1, "the first slot is announced exactly once");

    simulation = true;
    timers.run(0);
    assert.equal(delivered.length, 1, "nothing is sent while a simulation is active");

    simulation = false;
    timers.run(0);
    assert.equal(delivered.length, 2, "the third slot is announced after the simulation");

    // Firing the same notice again never repeats it.
    scheduler.fire(notices[2] as ReminderNotice);
    assert.equal(delivered.length, 2);
    scheduler.stop();
  });
});
