/**
 * S-167 — the .ics writer.
 *
 * A calendar read by other devices must be boring: CRLF everywhere, every
 * content line folded at 75 octets, one stable UID per event and an alarm on
 * each one.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { CalendarEvent } from "../../src/core/calendar-sync.ts";
import { toIcs } from "../../src/core/ics.ts";

const NOW = "2026-12-02T12:00:00.000Z";

function event(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    key: "learning-os:ponder-bragg-2theta",
    title: "Revisão: ponder-bragg-2theta",
    start: "2026-12-03T19:00:00.000Z",
    end: "2026-12-03T20:00:00.000Z",
    description: "Alvo: ponder-bragg-2theta\nabra o Learning_OS e use /retrieve",
    ...overrides,
  };
}

function linesOf(ics: string): string[] {
  return ics.split("\r\n").filter((line) => line.length > 0);
}

/** Undo RFC 5545 folding: a CRLF followed by one space disappears. */
function unfold(ics: string): string {
  return ics.replaceAll("\r\n ", "");
}

function valuesOf(ics: string, property: string): string[] {
  return linesOf(ics)
    .filter((line) => line.startsWith(`${property}:`))
    .map((line) => line.slice(property.length + 1));
}

describe("S-167 .ics writer", () => {
  it("writes a valid calendar with CRLF and folded lines", () => {
    const longTitle = `Revisão: ${"alvo-segredo-".repeat(8)}fim`;
    const ics = toIcs([event({ title: longTitle })], { alarmMinutes: 15, now: NOW, calName: "Learning_OS" });

    assert.ok(ics.startsWith("BEGIN:VCALENDAR\r\n"));
    assert.ok(ics.endsWith("END:VCALENDAR\r\n"));
    assert.equal(ics.includes("\n"), true);
    assert.doesNotMatch(ics, /(^|[^\r])\n/, "every line break is CRLF");
    assert.doesNotMatch(ics, /\r(?!\n)/, "a CR is always followed by LF");

    assert.match(ics, /BEGIN:VEVENT\r\n/);
    assert.match(ics, /END:VEVENT\r\n/);
    assert.match(ics, /BEGIN:VTIMEZONE\r\n/);
    assert.match(ics, /END:VTIMEZONE\r\n/);
    assert.equal((ics.match(/BEGIN:VTIMEZONE/g) ?? []).length, 1, "exactly one VTIMEZONE block");
    assert.match(ics, /VERSION:2\.0/);
    assert.match(ics, /X-WR-CALNAME:Learning_OS/);

    const encoder = new TextEncoder();
    for (const line of linesOf(ics)) {
      assert.ok(encoder.encode(line).length <= 75, `line over 75 octets: '${line}'`);
    }
    assert.ok(
      linesOf(ics).some((line) => line.startsWith(" ")),
      "the long title was folded",
    );
    assert.ok(unfold(ics).includes(`SUMMARY:${longTitle}`), "unfolding restores the original text");
  });

  it("each event has a stable UID and a VALARM", () => {
    const first = event();
    const second = event({
      key: "learning-os:reviews:2026-12-04",
      title: "2 revisões",
      start: "2026-12-04T19:00:00.000Z",
      end: "2026-12-04T19:30:00.000Z",
      description: "Abra o Learning_OS e use /retrieve.",
    });

    const ics = toIcs([first, second], { alarmMinutes: 15, now: NOW, calName: "Learning_OS" });
    const again = toIcs([first, second], { alarmMinutes: 15, now: NOW, calName: "Learning_OS" });

    assert.deepEqual(valuesOf(ics, "UID"), ["learning-os:ponder-bragg-2theta", "learning-os:reviews:2026-12-04"]);
    assert.deepEqual(valuesOf(again, "UID"), valuesOf(ics, "UID"), "UIDs do not depend on generation time");

    assert.equal((ics.match(/BEGIN:VALARM/g) ?? []).length, 2, "one alarm per event");
    assert.equal((ics.match(/END:VALARM/g) ?? []).length, 2);
    assert.equal((ics.match(/TRIGGER:-PT15M/g) ?? []).length, 2);
    assert.equal((ics.match(/ACTION:DISPLAY/g) ?? []).length, 2);

    const later = toIcs([first], { alarmMinutes: 30, now: NOW, calName: "Learning_OS" });
    assert.match(later, /TRIGGER:-PT30M/);
  });
});
