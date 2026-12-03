/**
 * S-167 — reminder events built from the routine and the schedule.
 *
 * The routine and its one-day exceptions become study events; due reviews are
 * grouped per local day. The retrieval question is never written to an event,
 * exactly as S-95 already requires for the Google mirror.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { CalendarEvent } from "../../src/core/calendar-sync.ts";
import { reminderEvents, sessionReminderLine } from "../../src/core/reminders.ts";
import type { Routine, RoutineException, Slot } from "../../src/core/routine.ts";
import type { ScheduleEntry } from "../../src/core/types.ts";

const TZ = "UTC";
const FROM = "2026-11-30";

function routine(slots: Slot[]): Routine {
  return {
    timeZone: TZ,
    week: { 0: slots, 1: slots, 2: slots, 3: slots, 4: slots, 5: slots, 6: slots },
  };
}

function entry(targetId: string, dueAt: string, question: string, archived = false): ScheduleEntry {
  return { targetId, dueAt, question, retrievals: archived ? 3 : 0, archived };
}

function eventsFor(
  schedule: readonly ScheduleEntry[] = [],
  exceptions: readonly RoutineException[] = [],
  slots: Slot[] = [{ start: "19:00", end: "20:00" }],
): CalendarEvent[] {
  return reminderEvents({ routine: routine(slots), exceptions, schedule, from: FROM, days: 14, tz: TZ });
}

function onDate(events: readonly CalendarEvent[], date: string): CalendarEvent[] {
  return events.filter((event) => event.key.includes(`:${date}`));
}

describe("S-167 reminder events", () => {
  it("routine slots and exceptions for 14 days become events", () => {
    const exception: RoutineException = { date: "2026-12-01", slots: [{ start: "21:00", end: "22:00" }] };
    const events = eventsFor([], [exception]);

    assert.equal(events.length, 14, "one study event per local day");
    assert.equal(new Set(events.map((event) => event.key)).size, 14, "every event key is unique");

    const first = onDate(events, "2026-11-30");
    assert.equal(first.length, 1);
    assert.equal(first[0]?.start, "2026-11-30T19:00:00.000Z");
    assert.equal(first[0]?.end, "2026-11-30T20:00:00.000Z");

    const exceptionDay = onDate(events, "2026-12-01");
    assert.equal(exceptionDay.length, 1);
    assert.equal(exceptionDay[0]?.start, "2026-12-01T21:00:00.000Z", "the exception replaces the week");
    assert.equal(exceptionDay[0]?.end, "2026-12-01T22:00:00.000Z");

    // The horizon is exactly 14 local dates, today included.
    assert.equal(onDate(events, "2026-12-13").length, 1);
    assert.equal(onDate(events, "2026-12-14").length, 0);
  });

  it("due reviews are grouped per day without the question text", () => {
    const questions = [
      "Qual é o valor de 2θ para o alvo segredo-alfa?",
      "Calcule o segredo-beta com λ = 0,1542 nm.",
      "O que significa segredo-gama?",
    ];
    const schedule = [
      entry("alpha", "2026-12-01T10:00:00.000Z", questions[0] ?? ""),
      entry("beta", "2026-12-01T12:00:00.000Z", questions[1] ?? ""),
      entry("gama", "2026-12-03T08:00:00.000Z", questions[2] ?? ""),
      entry("arquivado", "2026-12-02T08:00:00.000Z", "segredo-arquivado", true),
    ];

    const events = eventsFor(schedule);
    const reviews = events.filter((event) => event.key.startsWith("learning-os:reviews:"));

    assert.equal(reviews.length, 2, "one grouped event per day with due reviews");
    assert.equal(reviews[0]?.title, "2 revisões");
    assert.equal(reviews[1]?.title, "1 revisão");
    assert.equal(new Set(events.map((event) => event.key)).size, events.length);

    const serialized = JSON.stringify(events);
    for (const question of questions) {
      assert.equal(serialized.includes(question), false, "the retrieval question never leaves the store");
    }
    assert.equal(serialized.includes("segredo-"), false, "no fragment of a question leaks either");
    assert.equal(serialized.includes("arquivado"), false, "an archived entry is not a reminder");
  });

  it("an off day from /hoje off has no study event", () => {
    const off: RoutineException = { date: "2026-12-02", slots: [] };
    const events = eventsFor([], [off]);

    assert.equal(
      events.some((event) => event.key.startsWith("learning-os:routine:2026-12-02")),
      false,
      "the empty exception suppresses the day's routine events",
    );
    assert.equal(onDate(events, "2026-12-02").length, 0, "the off day has no event at all");
    assert.equal(onDate(events, "2026-12-03").length, 1, "the next day follows the week again");
  });
});

describe("S-167 opening line", () => {
  it("joins reviews, today's routine and the concurso countdown", () => {
    const line = sessionReminderLine({
      date: "2026-12-02",
      dueCount: 2,
      slots: [{ start: "19:00", end: "20:00" }],
      concurso: { title: "TRF-3", examDate: "2026-12-14" },
    });

    assert.equal(line, "Hoje: 2 revisões · rotina 19:00–20:00 · concurso TRF-3 em 12 dias");
  });
});
