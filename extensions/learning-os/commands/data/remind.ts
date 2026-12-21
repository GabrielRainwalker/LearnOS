/**
 * S-167 — `/remind`: the .ics calendar without a resident process.
 *
 * `ics` writes `learning-os.ics` to the data folder (or `--out <file>`), and
 * `status` shows the file, the automatic rewrite and what the next two weeks
 * hold. `auto on|off` is the only switch the Configurações page needs; the
 * setting lives next to the learner data and never in Git.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { CalendarEvent } from "../../../../src/core/calendar-sync.ts";
import { toIcs } from "../../../../src/core/ics.ts";
import {
  normalizeReminderSettings,
  REMINDER_ALARM_MINUTES,
  REMINDER_HORIZON_DAYS,
  type ReminderSettings,
  reminderEvents,
} from "../../../../src/core/reminders.ts";
import type { Routine } from "../../../../src/core/routine.ts";
import type { ScheduleEntry } from "../../../../src/core/types.ts";
import { dayKey, learnerTimeZone } from "../../../../src/core/usage.ts";
import { notice, technical, usage } from "../../notice.ts";
import type { LearningOsRuntime } from "../../runtime.ts";

export const CALENDAR_FILE = "learning-os.ics";
export const REMINDER_SETTINGS_FILE = "reminders.json";

const USAGE = usage("/remind ics [--out <arquivo>] | /remind status | /remind auto <on|off>");

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand("remind", {
    description:
      "Lembretes sem processo residente: grava o calendário .ics e mostra o arquivo e a reescrita automática.",
    handler: async (args, ctx) => {
      const text = (args ?? "").trim();
      try {
        if (text === "" || text === "status") {
          showStatus(rt, ctx);
          return;
        }

        const tokens = text.split(/\s+/).filter((token) => token.length > 0);
        const verb = tokens[0];
        if (verb === "ics") {
          const out = parseOut(tokens.slice(1));
          if (out === null) {
            ctx.ui.notify(USAGE, "error");
            return;
          }
          const path = writeCalendar(rt, out);
          ctx.ui.notify(`calendário gravado em ${path}.`, "info");
          return;
        }
        if (verb === "status") {
          showStatus(rt, ctx);
          return;
        }
        if (verb === "auto") {
          setAuto(rt, ctx, tokens[1]);
          return;
        }
        ctx.ui.notify(USAGE, "error");
      } catch (error) {
        ctx.ui.notify(notice("Não consegui atualizar os lembretes.", technical(messageOf(error))), "error");
      }
    },
  });
}

/** `<dataDir>/learning-os.ics`; the file a synced folder or the learner reads. */
export function calendarPath(rt: LearningOsRuntime): string {
  return join(rt.paths.dataDir, CALENDAR_FILE);
}

/** The reminder settings stored next to the learner data; missing means off. */
export function readReminderSettings(rt: LearningOsRuntime): ReminderSettings {
  try {
    const raw = readFileSync(join(rt.paths.dataDir, REMINDER_SETTINGS_FILE), "utf8");
    return normalizeReminderSettings(JSON.parse(raw));
  } catch {
    return normalizeReminderSettings(null);
  }
}

/** Merges one patch into the stored settings; returns what was written. */
export function writeReminderSettings(rt: LearningOsRuntime, patch: Partial<ReminderSettings>): ReminderSettings {
  const merged = normalizeReminderSettings({ ...readReminderSettings(rt), ...patch });
  mkdirSync(rt.paths.dataDir, { recursive: true });
  writeFileSync(join(rt.paths.dataDir, REMINDER_SETTINGS_FILE), `${JSON.stringify(merged, null, 2)}\n`, "utf8");
  return merged;
}

/** The events the next 14 local days produce, built from the live stores. */
export function upcomingReminderEvents(rt: LearningOsRuntime, now: Date = new Date()): CalendarEvent[] {
  const routine: Routine = rt.store.getRoutine() ?? { week: {}, timeZone: learnerTimeZone() };
  const tz = routine.timeZone;
  const from = dayKey(now.toISOString(), tz);
  return reminderEvents({
    routine,
    exceptions: rt.store.routineExceptions(),
    schedule: scheduleEntries(rt),
    from,
    days: REMINDER_HORIZON_DAYS,
    tz,
  });
}

/** Writes the calendar and returns the path; `out` wins over the data folder. */
export function writeCalendar(rt: LearningOsRuntime, out?: string, now: Date = new Date()): string {
  const events = upcomingReminderEvents(rt, now);
  const ics = toIcs(events, {
    alarmMinutes: REMINDER_ALARM_MINUTES,
    now: now.toISOString(),
    calName: "Learning_OS",
  });
  const path = out === undefined ? calendarPath(rt) : resolve(out);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, ics, "utf8");
  return path;
}

/**
 * Called at session start: rewrites the calendar only when the learner turned
 * `reminders.icsAuto` on. Returns the path written, or null when it is off.
 */
export function rewriteAutoCalendar(rt: LearningOsRuntime, now: Date = new Date()): string | null {
  if (!readReminderSettings(rt).icsAuto) return null;
  return writeCalendar(rt, undefined, now);
}

/** Every known schedule entry, once per target (the table is keyed by target). */
function scheduleEntries(rt: LearningOsRuntime): ScheduleEntry[] {
  const byTarget = new Map<string, ScheduleEntry>();
  for (const summary of rt.store.listExercises(10_000)) {
    const state = rt.store.load(summary.sessionId);
    const schedule = state?.schedule;
    if (schedule === undefined || schedule === null) continue;
    const previous = byTarget.get(schedule.targetId);
    if (previous === undefined || (previous.archived && !schedule.archived)) {
      byTarget.set(schedule.targetId, schedule);
    }
  }
  return [...byTarget.values()].sort((left, right) => compareText(left.dueAt, right.dueAt));
}

function parseOut(tokens: readonly string[]): string | undefined | null {
  if (tokens.length === 0) return undefined;
  if (tokens[0] === "--out") {
    const value = tokens[1];
    if (value === undefined || tokens.length > 2) return null;
    return value;
  }
  if (tokens[0]?.startsWith("--out=") === true) {
    const value = tokens[0].slice("--out=".length);
    return value.length > 0 && tokens.length === 1 ? value : null;
  }
  return null;
}

function setAuto(rt: LearningOsRuntime, ctx: ExtensionContext, value: string | undefined): void {
  if (value !== "on" && value !== "off") {
    ctx.ui.notify(USAGE, "error");
    return;
  }
  const settings = writeReminderSettings(rt, { icsAuto: value === "on" });
  const path = calendarPath(rt);
  if (settings.icsAuto) {
    const written = writeCalendar(rt);
    ctx.ui.notify(`reescrita automática ligada: ${written} é reescrito a cada sessão.`, "info");
    return;
  }
  ctx.ui.notify(`reescrita automática desligada; ${path} fica como está.`, "info");
}

function showStatus(rt: LearningOsRuntime, ctx: ExtensionContext): void {
  const settings = readReminderSettings(rt);
  const path = calendarPath(rt);
  const lines = [
    "Lembretes",
    `arquivo .ics: ${path} (${existsSync(path) ? "existe" : "não existe"})`,
    `reescrita automática: ${settings.icsAuto ? "ligada" : "desligada"}`,
  ];

  let events: CalendarEvent[] | null = null;
  try {
    events = upcomingReminderEvents(rt);
  } catch {
    // A malformed routine is reported by `/routine`; status still answers.
  }
  if (events !== null) {
    const reviews = events.filter((event) => event.key.startsWith("learning-os:reviews:")).length;
    lines.push(`próximos ${REMINDER_HORIZON_DAYS} dias: ${events.length} eventos (${reviews} dias com revisões)`);
  }
  lines.push("lembretes no navegador: configurados em Configurações → Lembretes.");
  ctx.ui.notify(lines.join("\n"), "info");
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
