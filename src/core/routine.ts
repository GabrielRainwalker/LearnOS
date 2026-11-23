/**
 * S-94 — the learner's weekly routine and its one-day exceptions.
 *
 * A routine is study slots per weekday plus the learner's time zone; an
 * exception replaces one local date only. Everything here is pure: the store
 * persists the JSON, the command edits it and the widget reads `nextSlot`.
 *
 * Wall-clock times are `HH:MM` in `routine.timeZone`. Converted instants use the
 * same correction as the calendar plan (S-95), so a due date and the routine
 * agree on what "09:00" means.
 */
import { dayKey } from "./usage.ts";

export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export interface Slot {
  /** Local start, `HH:MM`. */
  start: string;
  /** Local end, `HH:MM`; never earlier than or equal to `start`. */
  end: string;
  /** Break inside the slot, kept as learner-facing metadata. */
  breakMinutes?: number;
}

export interface Routine {
  week: Partial<Record<Weekday, Slot[]>>;
  timeZone: string;
}

export interface RoutineException {
  /** Local date, `YYYY-MM-DD`. */
  date: string;
  /** `[]` means no study that day. */
  slots: Slot[];
}

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** A week always repeats, so fourteen local days find every possible slot. */
const SLOT_HORIZON_DAYS = 14;

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const CLOCK_PATTERN = /^(\d{2}):(\d{2})$/;

interface DateParts {
  year: number;
  month: number;
  day: number;
  weekday: Weekday;
}

/**
 * Slots of a local date: the exception for that date when there is one, else
 * the week's slots. Overlapping or malformed slots are refused, and the result
 * is a copy sorted by start.
 */
export function slotsOn(routine: Routine, exceptions: readonly RoutineException[], date: string): Slot[] {
  const parts = requireDate(date);
  assertWeek(routine.week);

  const exception = exceptions.find((candidate) => candidate.date === date);
  const slots = exception === undefined ? (routine.week[parts.weekday] ?? []) : exception.slots;
  assertSlots(slots, `exceção de ${date}`);
  return sortSlots(slots);
}

/**
 * The first slot that starts after `now`, skipping the rest of today and every
 * day without study. Null when there is no routine slot within two weeks.
 */
export function nextSlot(
  routine: Routine,
  exceptions: readonly RoutineException[],
  now: Date,
): { date: string; slot: Slot } | null {
  const today = dayKey(now.toISOString(), routine.timeZone);
  const nowMs = now.getTime();

  for (let offset = 0; offset <= SLOT_HORIZON_DAYS; offset += 1) {
    const date = addDays(today, offset);
    for (const slot of slotsOn(routine, exceptions, date)) {
      const startMs = clockInstant(date, slot.start, routine.timeZone);
      if (startMs !== null && startMs > nowMs) return { date, slot };
    }
  }
  return null;
}

/** The weekday of a valid `YYYY-MM-DD` date; Sunday is 0. */
function requireDate(date: string): DateParts {
  const match = DATE_PATTERN.exec(date);
  if (!match) throw new Error(`data inválida: '${date}'`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  const utc = Date.UTC(year, month - 1, day);
  const parsed = new Date(utc);
  if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== day) {
    throw new Error(`data inválida: '${date}'`);
  }
  return { year, month, day, weekday: parsed.getUTCDay() as Weekday };
}

function assertWeek(week: Routine["week"]): void {
  for (const [key, slots] of Object.entries(week)) {
    const day = Number(key);
    if (!Number.isInteger(day) || day < 0 || day > 6) {
      throw new Error(`dia da semana inválido: '${key}'`);
    }
    if (slots === undefined) continue;
    assertSlots(slots, `dia ${key}`);
  }
}

function assertSlots(slots: readonly Slot[], where: string): void {
  for (const slot of slots) {
    if (!CLOCK_PATTERN.test(slot.start) || !CLOCK_PATTERN.test(slot.end)) {
      throw new Error(`${where}: faixa de horário inválida '${slot.start}-${slot.end}'`);
    }
    const start = minutesOf(slot.start);
    const end = minutesOf(slot.end);
    if (start === null || end === null || end <= start) {
      throw new Error(`${where}: faixa de horário inválida '${slot.start}-${slot.end}'`);
    }
    if (slot.breakMinutes !== undefined && (!Number.isInteger(slot.breakMinutes) || slot.breakMinutes < 0)) {
      throw new Error(`${where}: pausa inválida '${slot.breakMinutes}'`);
    }
  }

  const ordered = sortSlots(slots);
  for (let index = 1; index < ordered.length; index += 1) {
    const previous = ordered[index - 1];
    const current = ordered[index];
    if (previous === undefined || current === undefined) continue;
    if ((minutesOf(current.start) ?? 0) < (minutesOf(previous.end) ?? 0)) {
      throw new Error(
        `${where}: faixas sobrepostas '${previous.start}-${previous.end}' e '${current.start}-${current.end}'`,
      );
    }
  }
}

/** Only well-formed slots reach here; the clock check already rejected the rest. */
function sortSlots(slots: readonly Slot[]): Slot[] {
  return [...slots]
    .sort((left, right) => (minutesOf(left.start) ?? 0) - (minutesOf(right.start) ?? 0))
    .map((slot) => ({ ...slot }));
}

function minutesOf(clock: string): number | null {
  const match = CLOCK_PATTERN.exec(clock);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return hour * 60 + minute;
}

/** The absolute instant of a local wall clock in `timeZone`, or null when malformed. */
function clockInstant(date: string, clock: string, timeZone: string): number | null {
  const parts = requireDate(date);
  const minutes = minutesOf(clock);
  if (minutes === null) return null;

  const wallAsUtc = Date.UTC(parts.year, parts.month - 1, parts.day, Math.floor(minutes / 60), minutes % 60);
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
  const parts = requireDate(date);
  const shifted = new Date(Date.UTC(parts.year, parts.month - 1, parts.day) + days * DAY_MS);
  return `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}
