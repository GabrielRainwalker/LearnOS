/**
 * S-167 — a pure RFC 5545 writer for `learning-os.ics`.
 *
 * The file is generated, never parsed: every line ends in CRLF, a content line
 * is folded at 75 octets (a continuation starts with one space), and each event
 * carries a stable `learning-os:<key>` UID plus a 15-minute display alarm. Times
 * travel with the system `TZID` and one `VTIMEZONE` block, so a phone calendar
 * shows the learner's wall clock, not UTC.
 */
import type { CalendarEvent } from "./calendar-sync.ts";

export interface IcsOptions {
  /** Minutes before the event the alarm fires. */
  alarmMinutes: number;
  /** The generation instant, written as `DTSTAMP` (ISO-8601). */
  now: string;
  /** `X-WR-CALNAME`, the name a subscribed calendar shows. */
  calName: string;
}

const CRLF = "\r\n";
/** RFC 5545 §3.1: 75 octets per line, the leading continuation space included. */
const MAX_OCTETS = 75;
const FOLDED_CONTENT_OCTETS = MAX_OCTETS - 1;
const UID_PREFIX = "learning-os:";

/** Writes the whole calendar as text; no file is touched here. */
export function toIcs(events: readonly CalendarEvent[], opts: IcsOptions): string {
  const timeZone = systemTimeZone();
  const alarmMinutes = Number.isFinite(opts.alarmMinutes) ? Math.max(0, Math.trunc(opts.alarmMinutes)) : 0;
  const generatedAt = validInstant(opts.now) ?? new Date(0);

  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Learning_OS//Learning_OS//PT-BR",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeText(opts.calName)}`,
    `X-WR-TIMEZONE:${timeZone}`,
    ...timeZoneLines(timeZone, generatedAt),
  ];

  for (const event of events) {
    const start = validInstant(event.start);
    const end = validInstant(event.end);
    // A malformed event would make the whole subscription invalid; skip it.
    if (start === null || end === null) continue;

    lines.push(
      "BEGIN:VEVENT",
      `UID:${uidOf(event.key)}`,
      `DTSTAMP:${utcStamp(generatedAt)}`,
      `DTSTART;TZID=${timeZone}:${localStamp(start, timeZone)}`,
      `DTEND;TZID=${timeZone}:${localStamp(end, timeZone)}`,
      `SUMMARY:${escapeText(event.title)}`,
      `DESCRIPTION:${escapeText(event.description)}`,
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      "DESCRIPTION:Lembrete do Learning_OS",
      `TRIGGER:-PT${alarmMinutes}M`,
      "END:VALARM",
      "END:VEVENT",
    );
  }

  lines.push("END:VCALENDAR");
  return `${lines.map(foldLine).join(CRLF)}${CRLF}`;
}

/** A stable UID: `learning-os:<key>`, without repeating the prefix a plan key already has. */
function uidOf(key: string): string {
  return key.startsWith(UID_PREFIX) ? key : `${UID_PREFIX}${key}`;
}

function systemTimeZone(): string {
  const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  return typeof zone === "string" && zone.length > 0 ? zone : "UTC";
}

function validInstant(value: string): Date | null {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function timeZoneLines(timeZone: string, now: Date): string[] {
  const offset = offsetText(now.getTime(), timeZone);
  return [
    "BEGIN:VTIMEZONE",
    `TZID:${timeZone}`,
    `X-LIC-LOCATION:${timeZone}`,
    "BEGIN:STANDARD",
    "DTSTART:19700101T000000",
    `TZOFFSETFROM:${offset}`,
    `TZOFFSETTO:${offset}`,
    `TZNAME:${timeZone}`,
    "END:STANDARD",
    "END:VTIMEZONE",
  ];
}

/** `-0300`, `+0530`, `+0000` at the given instant. */
function offsetText(instantMs: number, timeZone: string): string {
  const minutes = zoneOffsetMinutes(instantMs, timeZone);
  const sign = minutes < 0 ? "-" : "+";
  const absolute = Math.abs(minutes);
  return `${sign}${pad2(Math.floor(absolute / 60))}${pad2(absolute % 60)}`;
}

function zoneOffsetMinutes(instantMs: number, timeZone: string): number {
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
  return Math.round((wallAsUtc - instantMs) / (60 * 1000));
}

/** `YYYYMMDDTHHMMSS` in the calendar's zone. */
function localStamp(date: Date, timeZone: string): string {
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
  const parts = new Map(formatter.formatToParts(date).map((part) => [part.type, part.value]));
  const year = parts.get("year") ?? "0000";
  const month = parts.get("month") ?? "01";
  const day = parts.get("day") ?? "01";
  const hour = String(Number(parts.get("hour") ?? "0") % 24).padStart(2, "0");
  const minute = parts.get("minute") ?? "00";
  const second = parts.get("second") ?? "00";
  return `${year}${month}${day}T${hour}${minute}${second}`;
}

/** `YYYYMMDDTHHMMSSZ`; `DTSTAMP` is always UTC. */
function utcStamp(date: Date): string {
  const iso = date.toISOString();
  return `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}T${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}Z`;
}

/** RFC 5545 TEXT: backslash, semicolon, comma and newline are escaped. */
function escapeText(value: string): string {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll(";", "\\;")
    .replaceAll(",", "\\,")
    .replaceAll("\r\n", "\\n")
    .replaceAll("\n", "\\n")
    .replaceAll("\r", "\\n");
}

/**
 * Folds one content line at 75 octets without splitting a UTF-8 sequence. The
 * continuation line starts with a single space, so its payload keeps 74 octets.
 */
function foldLine(line: string): string {
  const encoder = new TextEncoder();
  if (encoder.encode(line).length <= MAX_OCTETS) return line;

  const segments: string[] = [];
  let current = "";
  let octets = 0;
  let limit = MAX_OCTETS;

  for (const character of line) {
    const size = encoder.encode(character).length;
    if (octets + size > limit && current.length > 0) {
      segments.push(current);
      current = character;
      octets = size;
      limit = FOLDED_CONTENT_OCTETS;
    } else {
      current += character;
      octets += size;
    }
  }
  if (current.length > 0) segments.push(current);
  return segments.join(`${CRLF} `);
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}
