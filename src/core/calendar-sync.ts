/**
 * S-95 — calendar sync plan: a pure, idempotent diff between the schedule and
 * the dedicated calendar (docs/specs/S-95.md).
 *
 * The LearnerStore is the authority; the calendar is a mirror. A live schedule
 * entry owns exactly one event, keyed `learning-os:<targetId>`, and the plan is
 * the minimal set of operations that makes the mirror match the schedule. The
 * plan talks about `CalendarEvent`s, never Google: S-96 sends the operations.
 *
 * The event description never carries the retrieval question: it is a prompt to
 * be answered inside Learning_OS, and a shared calendar must not leak it.
 */
import type { ScheduleEntry } from "./types.ts";
import { dayKey } from "./usage.ts";

export interface CalendarEvent {
  /** Stable id derived from the schedule entry: `learning-os:<targetId>`. */
  key: string;
  title: string;
  start: string;
  end: string;
  description: string;
}

export type SyncOp =
  | { op: "create"; event: CalendarEvent }
  | { op: "update"; event: CalendarEvent }
  | { op: "delete"; key: string };

/** Only events with this prefix belong to Learning_OS; every other key is left alone. */
const KEY_PREFIX = "learning-os:";

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** How many local days to search for a routine slot before falling back. */
const SLOT_HORIZON_DAYS = 14;

/** No routine slot on or after the due date: place the event 30 minutes later. */
const FALLBACK_MINUTES = 30;

/** One placement in absolute time. */
interface Placement {
  startMs: number;
  endMs: number;
}

/**
 * One event per non-archived schedule entry, placed in the first routine slot
 * on or after `dueAt` (falls back to `dueAt + 30 min` when the routine has no
 * slot within two weeks). Events of archived or vanished entries are deleted;
 * events whose key does not start with `learning-os:` are never touched.
 *
 * `slotsFor` answers the local slots of one `YYYY-MM-DD` date with wall-clock
 * `HH:MM` times in `timeZone`, like S-94's routine. The function is pure and
 * idempotent: planning against the output of a previous plan yields no op.
 */
export function planCalendarSync(
  entries: readonly ScheduleEntry[],
  slotsFor: (date: string) => readonly { start: string; end: string }[],
  existing: readonly CalendarEvent[],
  timeZone: string,
): SyncOp[] {
  const live = entries
    .filter((entry) => !entry.archived)
    .sort((left, right) => compareText(left.targetId, right.targetId));

  const desired = new Map<string, CalendarEvent>();
  for (const entry of live) desired.set(keyFor(entry.targetId), desiredEvent(entry, slotsFor, timeZone));

  // First occurrence wins: a duplicated key is still one event in the mirror.
  const current = new Map<string, CalendarEvent>();
  for (const event of existing) if (!current.has(event.key)) current.set(event.key, event);

  const ops: SyncOp[] = [];
  for (const [key, event] of desired) {
    const found = current.get(key);
    if (found === undefined) ops.push({ op: "create", event });
    else if (!sameEvent(found, event)) ops.push({ op: "update", event });
  }

  const stale = [...current.keys()].filter((key) => key.startsWith(KEY_PREFIX) && !desired.has(key)).sort(compareText);
  for (const key of stale) ops.push({ op: "delete", key });

  return ops;
}

function keyFor(targetId: string): string {
  return `${KEY_PREFIX}${targetId}`;
}

function desiredEvent(
  entry: ScheduleEntry,
  slotsFor: (date: string) => readonly { start: string; end: string }[],
  timeZone: string,
): CalendarEvent {
  const placement = placementFor(entry.dueAt, slotsFor, timeZone);
  return {
    key: keyFor(entry.targetId),
    title: `Revisão: ${entry.targetId}`,
    start: new Date(placement.startMs).toISOString(),
    end: new Date(placement.endMs).toISOString(),
    // Only the target and the retrieval command: the question stays in the store.
    description: `Alvo: ${entry.targetId}\nabra o Learning_OS e use /retrieve`,
  };
}

function placementFor(
  dueAt: string,
  slotsFor: (date: string) => readonly { start: string; end: string }[],
  timeZone: string,
): Placement {
  const dueMs = new Date(dueAt).getTime();
  if (Number.isNaN(dueMs)) throw new RangeError(`invalid dueAt: ${dueAt}`);

  const dueDate = dayKey(dueAt, timeZone);
  for (let offset = 0; offset <= SLOT_HORIZON_DAYS; offset += 1) {
    const date = addDays(dueDate, offset);
    for (const slot of slotsFor(date)) {
      const startMs = clockInstant(date, slot.start, timeZone);
      if (startMs === null || startMs < dueMs) continue;
      const endMs = clockInstant(date, slot.end, timeZone) ?? startMs + FALLBACK_MINUTES * MINUTE_MS;
      return { startMs, endMs: endMs > startMs ? endMs : endMs + DAY_MS };
    }
  }

  const startMs = dueMs + FALLBACK_MINUTES * MINUTE_MS;
  return { startMs, endMs: startMs + FALLBACK_MINUTES * MINUTE_MS };
}

function sameEvent(left: CalendarEvent, right: CalendarEvent): boolean {
  return (
    left.title === right.title &&
    left.start === right.start &&
    left.end === right.end &&
    left.description === right.description
  );
}

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const CLOCK_PATTERN = /^(\d{2}):(\d{2})$/;

interface DateParts {
  year: number;
  month: number;
  day: number;
}

function parseDate(date: string): DateParts | null {
  const match = DATE_PATTERN.exec(date);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return { year, month, day };
}

function parseClock(clock: string): { hour: number; minute: number } | null {
  const match = CLOCK_PATTERN.exec(clock);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return { hour, minute };
}

/** The absolute instant of a local wall clock in `timeZone`, or `null` when malformed. */
function clockInstant(date: string, clock: string, timeZone: string): number | null {
  const parts = parseDate(date);
  const time = parseClock(clock);
  if (!parts || !time) return null;

  const wallAsUtc = Date.UTC(parts.year, parts.month - 1, parts.day, time.hour, time.minute);
  // First guess assumes UTC, then read the real offset at that instant and
  // correct. A second read settles the DST edges (the gap is never a study slot).
  const firstOffset = zoneOffsetMs(wallAsUtc, timeZone);
  return wallAsUtc - zoneOffsetMs(wallAsUtc - firstOffset, timeZone);
}

/** Milliseconds the zone is ahead of UTC at `instantMs` (negative west of Greenwich). */
function zoneOffsetMs(instantMs: number, timeZone: string): number {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const parts = new Map(formatter.formatToParts(new Date(instantMs)).map((part) => [part.type, part.value]));
  const wallAsUtc = Date.UTC(
    Number(parts.get("year")),
    Number(parts.get("month")) - 1,
    Number(parts.get("day")),
    Number(parts.get("hour")) % 24,
    Number(parts.get("minute")),
    Number(parts.get("second")),
  );
  return wallAsUtc - instantMs;
}

/** `date` plus whole calendar days, staying a local date string. */
function addDays(date: string, days: number): string {
  const parts = parseDate(date);
  if (!parts) return date;
  const shifted = new Date(Date.UTC(parts.year, parts.month - 1, parts.day) + days * DAY_MS);
  return `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** ISO-8601 text orders deterministically; never locale-dependent. */
function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}
