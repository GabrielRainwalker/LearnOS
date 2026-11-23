/**
 * S-94 — the weekly routine, one-day exceptions and the next slot.
 *
 * A routine is study slots per weekday in the learner's time zone. An exception
 * replaces one local date only, and its empty slot list means "no study that
 * day". Overlapping slots are refused instead of silently ordered.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { nextSlot, type Routine, type RoutineException, slotsOn } from "../../src/core/routine.ts";

const TZ = "UTC";

/** 2026-11-23 is a Monday; 2026-11-24 a Tuesday, 2026-11-25 a Wednesday. */
function routine(): Routine {
  return {
    timeZone: TZ,
    week: {
      1: [{ start: "09:00", end: "10:00" }],
      2: [{ start: "19:00", end: "20:00" }],
    },
  };
}

describe("S-94 — profile routine", () => {
  it("an exception changes only its own date", () => {
    const exceptions: RoutineException[] = [
      { date: "2026-11-24", slots: [{ start: "14:00", end: "15:00" }] },
      { date: "2026-12-01", slots: [] },
    ];

    assert.deepEqual(slotsOn(routine(), exceptions, "2026-11-24"), [{ start: "14:00", end: "15:00" }]);
    // The exception does not leak into the previous or the next Tuesday.
    assert.deepEqual(slotsOn(routine(), exceptions, "2026-11-17"), [{ start: "19:00", end: "20:00" }]);
    assert.deepEqual(slotsOn(routine(), exceptions, "2026-12-08"), [{ start: "19:00", end: "20:00" }]);
    // An empty exception means no study that day, not "fall back to the week".
    assert.deepEqual(slotsOn(routine(), exceptions, "2026-12-01"), []);
    // Every other day still follows the week; Sunday (0) has no slot.
    assert.deepEqual(slotsOn(routine(), exceptions, "2026-11-23"), [{ start: "09:00", end: "10:00" }]);
    assert.deepEqual(slotsOn(routine(), exceptions, "2026-11-22"), []);
  });

  it("nextSlot skips past slots and days without study", () => {
    const week = routine();

    // Before the slot starts: today's slot is next.
    assert.deepEqual(nextSlot(week, [], new Date("2026-11-23T08:00:00.000Z")), {
      date: "2026-11-23",
      slot: { start: "09:00", end: "10:00" },
    });

    // Inside or after the slot: it is past, so the week's next day wins
    // (Monday has no later slot and Tuesday is the next study day).
    assert.deepEqual(nextSlot(week, [], new Date("2026-11-23T09:30:00.000Z")), {
      date: "2026-11-24",
      slot: { start: "19:00", end: "20:00" },
    });

    // An exception for tomorrow is used.
    const exception: RoutineException[] = [{ date: "2026-11-24", slots: [{ start: "14:00", end: "15:00" }] }];
    assert.deepEqual(nextSlot(week, exception, new Date("2026-11-23T10:00:00.000Z")), {
      date: "2026-11-24",
      slot: { start: "14:00", end: "15:00" },
    });

    // A day closed by an exception is skipped like any day without study
    // (Wednesday has no slot either), so the next slot is next Monday.
    const closed: RoutineException[] = [{ date: "2026-11-24", slots: [] }];
    assert.deepEqual(nextSlot(week, closed, new Date("2026-11-23T10:00:00.000Z")), {
      date: "2026-11-30",
      slot: { start: "09:00", end: "10:00" },
    });

    // After the last study day of the week (Tuesday), the next slot is next Monday.
    assert.deepEqual(nextSlot(week, [], new Date("2026-11-25T20:00:00.000Z")), {
      date: "2026-11-30",
      slot: { start: "09:00", end: "10:00" },
    });

    // No slot anywhere: no next session.
    assert.equal(nextSlot({ week: {}, timeZone: TZ }, [], new Date("2026-11-23T10:00:00.000Z")), null);
  });

  it("overlapping slots are refused", () => {
    const overlapping: Routine = {
      timeZone: TZ,
      week: {
        1: [
          { start: "09:00", end: "10:00" },
          { start: "09:30", end: "10:30" },
        ],
      },
    };
    assert.throws(() => slotsOn(overlapping, [], "2026-11-23"), /sobrepostas/);

    const exception: RoutineException[] = [
      {
        date: "2026-11-24",
        slots: [
          { start: "14:00", end: "16:00" },
          { start: "15:00", end: "17:00" },
        ],
      },
    ];
    assert.throws(() => slotsOn(routine(), exception, "2026-11-24"), /sobrepostas/);
    assert.throws(() => nextSlot(overlapping, [], new Date("2026-11-23T08:00:00.000Z")), /sobrepostas/);

    // Touching slots are not overlapping, and a reversed slot is refused.
    assert.equal(
      slotsOn(
        {
          week: {
            1: [
              { start: "09:00", end: "10:00" },
              { start: "10:00", end: "11:00" },
            ],
          },
          timeZone: TZ,
        },
        [],
        "2026-11-23",
      ).length,
      2,
    );
    assert.throws(
      () => slotsOn({ week: { 1: [{ start: "10:00", end: "09:00" }] }, timeZone: TZ }, [], "2026-11-23"),
      /faixa de horário inválida/,
    );
  });
});
