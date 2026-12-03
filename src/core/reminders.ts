/**
 * S-167 — reminder events for the .ics file and the opening line.
 *
 * Everything here is pure: the routine and its one-day exceptions become study
 * events, and the non-archived schedule entries become one grouped review event
 * per local day. S-95's rule still holds: an event never carries the retrieval
 * question, because a subscribed calendar is shared with other devices.
 */
import type { CalendarEvent } from "./calendar-sync.ts";
import { type Routine, type RoutineException, type Slot, slotsOn } from "./routine.ts";
import type { ScheduleEntry } from "./types.ts";
import { dayKey } from "./usage.ts";

/** The alarm every reminder event carries, in minutes (S-167). */
export const REMINDER_ALARM_MINUTES = 15;

/** How many local days `/remind ics` covers, today included. */
export const REMINDER_HORIZON_DAYS = 14;

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** Where a review event sits when the day has no routine slot. */
const REVIEW_FALLBACK_START = "09:00";
const REVIEW_FALLBACK_MINUTES = 30;

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const CLOCK_PATTERN = /^(\d{2}):(\d{2})$/;

/** The settings the Configurações page edits (S-167). */
export interface ReminderSettings {
  /** Rewrite `learning-os.ics` at every session start. */
  icsAuto: boolean;
  /** The learner allowed browser notifications. */
  browser: boolean;
}

export const DEFAULT_REMINDER_SETTINGS: ReminderSettings = Object.freeze({ icsAuto: false, browser: false });

/** Reads a stored settings object; anything malformed falls back per field. */
export function normalizeReminderSettings(value: unknown): ReminderSettings {
  if (typeof value !== "object" || value === null) return { ...DEFAULT_REMINDER_SETTINGS };
  const raw = value as Record<string, unknown>;
  return {
    icsAuto: raw["icsAuto"] === true,
    browser: raw["browser"] === true,
  };
}

export interface ReminderInput {
  routine: Routine;
  exceptions: readonly RoutineException[];
  schedule: readonly ScheduleEntry[];
  /** First local date, `YYYY-MM-DD`. */
  from: string;
  days: number;
  tz: string;
}

interface Placement {
  startMs: number;
  endMs: number;
}

/**
 * The next `days` local dates as calendar events: one per routine slot (the
 * exception replaces the week for its date), plus one event per day with due
 * reviews, titled "N revisões". Events are sorted by start, then key, so the
 * .ics file is deterministic.
 */
export function reminderEvents(input: ReminderInput): CalendarEvent[] {
  if (!Number.isInteger(input.days) || input.days <= 0) return [];
  if (parseDate(input.from) === null) return [];

  const endDate = addDays(input.from, input.days);
  const reviewsByDay = new Map<string, number>();

  for (const entry of input.schedule) {
    if (entry.archived) continue;
    let dueDate: string;
    try {
      dueDate = dayKey(entry.dueAt, input.tz);
    } catch {
      continue;
    }
    if (parseDate(dueDate) === null) continue;
    // An overdue review is still waiting today; one beyond the horizon is not
    // part of this file.
    const day = dueDate < input.from ? input.from : dueDate;
    if (day >= endDate) continue;
    reviewsByDay.set(day, (reviewsByDay.get(day) ?? 0) + 1);
  }

  const events: CalendarEvent[] = [];
  let date = input.from;
  for (let index = 0; index < input.days; index += 1) {
    const slots = slotsOn(input.routine, input.exceptions, date);
    slots.forEach((slot, slotIndex) => {
      const placement = placementOf(date, slot, input.tz);
      if (placement === null) return;
      events.push({
        key: `learning-os:routine:${date}:${slotIndex}`,
        title: "Estudo",
        start: new Date(placement.startMs).toISOString(),
        end: new Date(placement.endMs).toISOString(),
        description: `Rotina de estudo: ${slot.start}–${slot.end}`,
      });
    });

    const reviews = reviewsByDay.get(date) ?? 0;
    if (reviews > 0) {
      const placement = reviewPlacement(date, slots, input.tz);
      if (placement !== null) {
        events.push({
          key: `learning-os:reviews:${date}`,
          title: reviews === 1 ? "1 revisão" : `${reviews} revisões`,
          start: new Date(placement.startMs).toISOString(),
          end: new Date(placement.endMs).toISOString(),
          // The question lives in the LearnerStore; the calendar never sees it.
          description: "Abra o Learning_OS e use /retrieve.",
        });
      }
    }

    date = addDays(date, 1);
  }

  return events.sort((left, right) => compareText(left.start, right.start) || compareText(left.key, right.key));
}

/** One routine slot as absolute time, in the routine's zone. */
function placementOf(date: string, slot: Slot, tz: string): Placement | null {
  const startMs = clockInstant(date, slot.start, tz);
  if (startMs === null) return null;
  const endMs = clockInstant(date, slot.end, tz);
  return { startMs, endMs: endMs !== null && endMs > startMs ? endMs : startMs + REVIEW_FALLBACK_MINUTES * MINUTE_MS };
}

/** Reviews sit inside the day's first slot, or at 09:00 when the day is off. */
function reviewPlacement(date: string, slots: readonly Slot[], tz: string): Placement | null {
  const first = slots[0];
  if (first === undefined) {
    const startMs = clockInstant(date, REVIEW_FALLBACK_START, tz);
    if (startMs === null) return null;
    return { startMs, endMs: startMs + REVIEW_FALLBACK_MINUTES * MINUTE_MS };
  }
  const startMs = clockInstant(date, first.start, tz);
  if (startMs === null) return null;
  const endMs = startMs + REVIEW_FALLBACK_MINUTES * MINUTE_MS;
  const slotEnd = clockInstant(date, first.end, tz);
  return { startMs, endMs: slotEnd !== null && slotEnd > startMs && slotEnd < endMs ? slotEnd : endMs };
}

/** The single opening line the terminal shows (S-167). */
export interface SessionReminderInput {
  date: string;
  dueCount: number;
  slots: readonly Slot[];
  concurso: { title: string; examDate?: string } | null;
}

export function sessionReminderLine(input: SessionReminderInput): string {
  const reviews = Math.max(0, Math.trunc(input.dueCount));
  const segments = [`Hoje: ${reviews} ${reviews === 1 ? "revisão" : "revisões"}`];

  const routine =
    input.slots.length === 0
      ? "sem rotina"
      : `rotina ${input.slots.map((slot) => `${slot.start}–${slot.end}`).join(" · ")}`;
  segments.push(routine);

  if (input.concurso !== null) {
    const days = input.concurso.examDate === undefined ? null : daysUntil(input.date, input.concurso.examDate);
    segments.push(
      days === null
        ? `concurso ${input.concurso.title}`
        : `concurso ${input.concurso.title} em ${days} ${days === 1 ? "dia" : "dias"}`,
    );
  }

  return segments.join(" · ");
}

function daysUntil(from: string, to: string): number | null {
  const start = parseDate(from);
  const end = parseDate(to);
  if (start === null || end === null) return null;
  const startMs = Date.UTC(start.year, start.month - 1, start.day);
  const endMs = Date.UTC(end.year, end.month - 1, end.day);
  return Math.max(0, Math.round((endMs - startMs) / DAY_MS));
}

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
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== day)
    return null;
  return { year, month, day };
}

function clockInstant(date: string, clock: string, tz: string): number | null {
  const parts = parseDate(date);
  const match = CLOCK_PATTERN.exec(clock);
  if (parts === null || match === null) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;

  const wallAsUtc = Date.UTC(parts.year, parts.month - 1, parts.day, hour, minute);
  const firstOffset = zoneOffsetMs(wallAsUtc, tz);
  return wallAsUtc - zoneOffsetMs(wallAsUtc - firstOffset, tz);
}

function zoneOffsetMs(instantMs: number, tz: string): number {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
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

function addDays(date: string, days: number): string {
  const parts = parseDate(date);
  if (parts === null) return date;
  const shifted = new Date(Date.UTC(parts.year, parts.month - 1, parts.day) + days * DAY_MS);
  return `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}
