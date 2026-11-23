/**
 * S-95: calendar sync plan (docs/specs/S-95.md).
 *
 * The plan is a pure diff: one event per non-archived schedule entry, keyed
 * `learning-os:<targetId>`, placed in the first routine slot on or after the
 * due date. Applying it and planning again is a fixed point, archiving an entry
 * deletes its event, events from other sources are never touched, and the
 * retrieval question never leaves the LearnerStore.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { type CalendarEvent, planCalendarSync, type SyncOp } from "../../src/core/calendar-sync.ts";
import type { ScheduleEntry } from "../../src/core/types.ts";

const TZ = "UTC";

function entry(targetId: string, dueAt: string, archived = false): ScheduleEntry {
  return {
    targetId,
    question: `Qual é o valor de 2θ para o alvo segredo-${targetId}?`,
    dueAt,
    retrievals: archived ? 3 : 0,
    archived,
  };
}

/** `slotsFor` from an explicit timetable keyed by local date. */
function timetable(days: Readonly<Record<string, readonly { start: string; end: string }[]>>) {
  return (date: string) => days[date] ?? [];
}

/** `slotsFor` that offers the same slot every day. */
function daily(start: string, end: string) {
  return () => [{ start, end }];
}

/** The calendar after applying `ops` to `existing`: exactly what S-96 would send. */
function apply(ops: readonly SyncOp[], existing: readonly CalendarEvent[]): CalendarEvent[] {
  const byKey = new Map(existing.map((event) => [event.key, event]));
  for (const op of ops) {
    if (op.op === "delete") byKey.delete(op.key);
    else byKey.set(op.event.key, op.event);
  }
  return [...byKey.values()];
}

/** Every event the plan would write (creates and updates), in plan order. */
function planned(ops: readonly SyncOp[]): CalendarEvent[] {
  return ops.flatMap((op) => (op.op === "delete" ? [] : [op.event]));
}

function onlyEvent(ops: readonly SyncOp[]): CalendarEvent {
  const events = planned(ops);
  assert.equal(events.length, 1, "the plan writes exactly one event");
  const [event] = events;
  assert.ok(event);
  return event;
}

describe("S-95 calendar sync plan", () => {
  it("applying the plan and planning again yields no operation", () => {
    const alpha = entry("alpha", "2026-11-12T07:00:00.000Z");
    const beta = entry("beta", "2026-11-14T20:00:00.000Z");
    const entries = [alpha, beta];
    const slotsFor = daily("09:00", "10:00");

    const first = planCalendarSync(entries, slotsFor, [], TZ);
    assert.equal(first.length, 2);
    assert.ok(
      first.every((op) => op.op === "create"),
      "an empty calendar gets only creates",
    );

    const calendar = apply(first, []);
    assert.deepEqual(planCalendarSync(entries, slotsFor, calendar, TZ), []);

    // A moved due date is one update; applying it is again a fixed point.
    const moved = [entry("alpha", "2026-11-13T07:00:00.000Z"), beta];
    const second = planCalendarSync(moved, slotsFor, calendar, TZ);
    assert.deepEqual(
      second.map((op) => op.op),
      ["update"],
    );

    const updated = apply(second, calendar);
    assert.deepEqual(planCalendarSync(moved, slotsFor, updated, TZ), []);
  });

  it("an archived entry's event is deleted and events not created by Learning_OS are never touched", () => {
    const foreign: CalendarEvent = {
      key: "reuniao-com-ana",
      title: "Reunião com Ana",
      start: "2026-11-12T12:00:00.000Z",
      end: "2026-11-12T13:00:00.000Z",
      description: "compromisso pessoal",
    };
    const stale: CalendarEvent = {
      key: "learning-os:old-target",
      title: "Revisão: old-target",
      start: "2026-11-12T09:00:00.000Z",
      end: "2026-11-12T10:00:00.000Z",
      description: "Alvo: old-target",
    };
    const existing = [foreign, stale];

    const plan = planCalendarSync(
      [entry("old-target", "2026-11-12T07:00:00.000Z", true)],
      daily("09:00", "10:00"),
      existing,
      TZ,
    );

    assert.deepEqual(plan, [{ op: "delete", key: "learning-os:old-target" }]);
    assert.deepEqual(apply(plan, existing), [foreign], "the foreign event survives untouched");
    assert.deepEqual(
      planCalendarSync(
        [entry("old-target", "2026-11-12T07:00:00.000Z", true)],
        daily("09:00", "10:00"),
        apply(plan, existing),
        TZ,
      ),
      [],
    );
  });

  it("the event description never contains the retrieval question", () => {
    const target = entry("ponder-bragg-2theta", "2026-11-12T07:00:00.000Z");
    const event = onlyEvent(planCalendarSync([target], daily("09:00", "10:00"), [], TZ));

    assert.equal(event.key, "learning-os:ponder-bragg-2theta");
    assert.equal(event.title, "Revisão: ponder-bragg-2theta");
    assert.ok(event.description.includes("ponder-bragg-2theta"), "the description names the target");
    assert.ok(event.description.includes("abra o Learning_OS e use /retrieve"));
    assert.equal(event.description.includes(target.question), false);
    assert.equal(event.description.includes("segredo-ponder-bragg-2theta"), false, "no fragment of the question leaks");
    assert.equal(event.title.includes(target.question), false);
  });

  it("events are placed in the first routine slot on or after the due date", () => {
    const slotsFor = timetable({
      "2026-11-12": [
        { start: "09:00", end: "10:00" },
        { start: "14:00", end: "15:00" },
      ],
      "2026-11-13": [{ start: "09:00", end: "10:00" }],
    });

    // Due before the day's first slot: same day, using the slot's own end.
    const early = onlyEvent(planCalendarSync([entry("early", "2026-11-12T07:00:00.000Z")], slotsFor, [], TZ));
    assert.equal(early.start, "2026-11-12T09:00:00.000Z");
    assert.equal(early.end, "2026-11-12T10:00:00.000Z");

    // Due between slots: the first slot still ahead that day.
    const between = onlyEvent(planCalendarSync([entry("between", "2026-11-12T11:30:00.000Z")], slotsFor, [], TZ));
    assert.equal(between.start, "2026-11-12T14:00:00.000Z");

    // Exactly on a slot start counts: "on or after", not "after".
    const exact = onlyEvent(planCalendarSync([entry("exact", "2026-11-12T14:00:00.000Z")], slotsFor, [], TZ));
    assert.equal(exact.start, "2026-11-12T14:00:00.000Z");

    // Due after every slot: the next day's first slot.
    const late = onlyEvent(planCalendarSync([entry("late", "2026-11-12T16:00:00.000Z")], slotsFor, [], TZ));
    assert.equal(late.start, "2026-11-13T09:00:00.000Z");

    // The slot is the learner's wall clock: 09:00 in São Paulo is 12:00 UTC.
    const zoned = onlyEvent(
      planCalendarSync([entry("zoned", "2026-11-12T11:00:00.000Z")], daily("09:00", "10:00"), [], "America/Sao_Paulo"),
    );
    assert.equal(zoned.start, "2026-11-12T12:00:00.000Z");

    // No routine at all: the fallback is dueAt + 30 min.
    const fallback = onlyEvent(planCalendarSync([entry("no-routine", "2026-11-12T07:00:00.000Z")], () => [], [], TZ));
    assert.equal(fallback.start, "2026-11-12T07:30:00.000Z");
  });
});
