/**
 * S-96 — `npm run calendar:sync`: the LearnerStore is the authority, the
 * dedicated Google calendar is a mirror.
 *
 * One run refreshes the token, finds or creates the calendar named
 * "Learning_OS — revisões", lists every event Learning_OS owns, and sends the
 * operations from `planCalendarSync` (S-95). Running it twice writes nothing
 * the second time: each event carries `extendedProperties.private.learningOsKey`
 * derived from its `ScheduleEntry`. Events without that property are invisible
 * to the plan and are never modified or deleted.
 *
 * A write is never retried: a failed insert/patch/delete exits 1, and the next
 * run plans from the real calendar again. Reads retry once inside `GoogleApi`.
 */
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import type { SQLOutputValue } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { type CalendarEvent, planCalendarSync, type SyncOp } from "../../src/core/calendar-sync.ts";
import { type Routine, type RoutineException, slotsOn } from "../../src/core/routine.ts";
import type { ScheduleEntry } from "../../src/core/types.ts";
import { learnerTimeZone } from "../../src/core/usage.ts";
import { resolveDataDir } from "../../src/state/data-dir.ts";
import { openDatabase } from "../../src/state/db.ts";
import { activeProfile, profilePaths } from "../../src/state/profiles.ts";
import {
  type FetchLike,
  GoogleApi,
  type GoogleCalendar,
  type GoogleEvent,
  type GoogleEventInput,
  readOAuthClientFile,
  readOAuthTokenFile,
  redactSecrets,
  refreshOAuthToken,
  writeOAuthTokenFile,
} from "./google.ts";

/** The one calendar this app owns; the name is learner-facing. */
export const CALENDAR_NAME = "Learning_OS — revisões";

/** LearnerStore settings key holding the dedicated calendar id. */
export const CALENDAR_ID_KEY = "calendar.id";

/** Private extended property that marks an event as owned by Learning_OS. */
export const LEARNING_OS_PROPERTY = "learningOs";

export interface SyncResult {
  calendarId: string;
  created: number;
  updated: number;
  removed: number;
}

export interface SyncOptions {
  env?: Readonly<Record<string, string | undefined>>;
  fetchImpl?: FetchLike;
  now?: Date;
  stdout?: (line: string) => void;
}

type Row = Record<string, SQLOutputValue>;

/** One event found in Google, with the id needed to patch or delete it. */
interface MirroredEvent {
  event: CalendarEvent;
  eventId: string;
}

export async function runCalendarSync(options: SyncOptions = {}): Promise<SyncResult> {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? fetch;
  const stdout = options.stdout ?? ((line: string) => console.log(line));
  const now = options.now ?? new Date();

  // Every secret the run touches is collected so an unexpected error message
  // (a network stack, a proxy, a future Google field) still cannot leak one.
  const secrets: (string | undefined)[] = [];

  try {
    const dataDir = resolveDataDir(env);
    const paths = profilePaths(dataDir, activeProfile(dataDir));
    const clientPath = join(paths.dir, "google-oauth-client.json");
    const tokenPath = join(paths.dir, "google-oauth-token.json");

    if (!existsSync(clientPath)) {
      throw new Error(`missing OAuth client JSON: save it as ${clientPath}`);
    }
    if (!existsSync(tokenPath)) {
      throw new Error(`missing OAuth token: run \`npm run calendar:connect\` first (${tokenPath})`);
    }
    if (!existsSync(paths.learnerDb)) {
      throw new Error(`missing LearnerStore at ${paths.learnerDb}; run Learning_OS once first`);
    }

    const client = readOAuthClientFile(clientPath);
    secrets.push(client.clientSecret);
    const stored = readOAuthTokenFile(tokenPath);
    secrets.push(stored.access_token, stored.refresh_token);

    // 1. Refresh the token; the new one replaces the file.
    const token = await refreshOAuthToken(client, stored, { env, fetchImpl, now });
    secrets.push(token.access_token);
    writeOAuthTokenFile(tokenPath, token);

    const db = openDatabase(paths.learnerDb);
    try {
      const settings = readSettings(db);
      const routine = readRoutine(db);
      const exceptions = routine === null ? [] : readRoutineExceptions(db);
      const entries = readSchedule(db);
      const timeZone = routine?.timeZone ?? learnerTimeZone(env);
      const slotsFor = (date: string): readonly { start: string; end: string }[] =>
        routine === null ? [] : slotsOn(routine, exceptions, date);

      const api = new GoogleApi({ accessToken: token.access_token, env, fetchImpl });

      // 2. Find or create the dedicated calendar by its stored id.
      const calendar = await findOrCreateCalendar(api, settings.get(CALENDAR_ID_KEY), timeZone, db);

      // 3. Every event this app owns; anything else never enters the plan.
      const mirrored = (await api.listEvents(calendar.id)).flatMap((raw) => {
        const found = toMirroredEvent(raw);
        return found === null ? [] : [found];
      });
      const byKey = new Map<string, MirroredEvent>();
      for (const item of mirrored) if (!byKey.has(item.event.key)) byKey.set(item.event.key, item);

      // 4. Apply the pure plan.
      const ops = planCalendarSync(
        entries,
        slotsFor,
        [...byKey.values()].map((item) => item.event),
        timeZone,
      );
      const result = await applyOps(api, calendar.id, ops, byKey);

      // 5. The one line the learner sees.
      stdout(`${result.created} criados, ${result.updated} atualizados, ${result.removed} removidos`);
      return { calendarId: calendar.id, ...result };
    } finally {
      db.close();
    }
  } catch (error) {
    throw new Error(redactSecrets(messageOf(error), secrets));
  }
}

async function findOrCreateCalendar(
  api: GoogleApi,
  storedId: string | undefined,
  timeZone: string,
  db: ReturnType<typeof openDatabase>,
): Promise<GoogleCalendar> {
  if (storedId !== undefined && storedId.length > 0) {
    const found = await api.getCalendar(storedId);
    if (found !== null) return found;
  }
  const created = await api.createCalendar(CALENDAR_NAME, timeZone);
  writeSetting(db, CALENDAR_ID_KEY, created.id);
  return created;
}

async function applyOps(
  api: GoogleApi,
  calendarId: string,
  ops: readonly SyncOp[],
  byKey: ReadonlyMap<string, MirroredEvent>,
): Promise<{ created: number; updated: number; removed: number }> {
  let created = 0;
  let updated = 0;
  let removed = 0;

  for (const op of ops) {
    if (op.op === "create") {
      await api.insertEvent(calendarId, eventInput(op.event));
      created += 1;
      continue;
    }
    const found = byKey.get(op.op === "update" ? op.event.key : op.key);
    if (found === undefined) continue;
    if (op.op === "update") {
      await api.patchEvent(calendarId, found.eventId, eventInput(op.event));
      updated += 1;
    } else {
      await api.deleteEvent(calendarId, found.eventId);
      removed += 1;
    }
  }

  return { created, updated, removed };
}

function eventInput(event: CalendarEvent): GoogleEventInput {
  return {
    summary: event.title,
    description: event.description,
    start: { dateTime: event.start },
    end: { dateTime: event.end },
    extendedProperties: {
      private: {
        [LEARNING_OS_PROPERTY]: "1",
        learningOsKey: event.key,
      },
    },
  };
}

/**
 * A Google event we own, or null. An event without our private key is not ours:
 * the client never trusts Google's filter alone.
 */
function toMirroredEvent(raw: GoogleEvent): MirroredEvent | null {
  const key = raw.extendedProperties?.private?.["learningOsKey"];
  const eventId = raw.id;
  const start = raw.start?.dateTime ?? raw.start?.date;
  const end = raw.end?.dateTime ?? raw.end?.date;
  if (key === undefined || key.length === 0 || eventId === undefined || eventId.length === 0) return null;
  if (start === undefined || end === undefined) return null;

  return {
    eventId,
    event: {
      key,
      title: raw.summary ?? "",
      start: normalizeInstant(start),
      end: normalizeInstant(end),
      description: raw.description ?? "",
    },
  };
}

/** Google may answer `…:00Z`; the plan compares ISO text, so settle on `toISOString()`. */
function normalizeInstant(value: string): string {
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? value : new Date(ms).toISOString();
}

function readSettings(db: ReturnType<typeof openDatabase>): Map<string, string> {
  const settings = new Map<string, string>();
  for (const row of db.prepare("SELECT key, value FROM settings").all() as Row[]) {
    settings.set(String(row["key"]), String(row["value"]));
  }
  return settings;
}

function writeSetting(db: ReturnType<typeof openDatabase>, key: string, value: string): void {
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(key, value);
}

function readRoutine(db: ReturnType<typeof openDatabase>): Routine | null {
  const row = db.prepare("SELECT json FROM routine WHERE id = 1").get();
  if (row === undefined) return null;
  return JSON.parse(String(row["json"])) as Routine;
}

function readRoutineExceptions(db: ReturnType<typeof openDatabase>): RoutineException[] {
  return (db.prepare("SELECT date, json FROM routine_exceptions ORDER BY date").all() as Row[]).map((row) => {
    const stored = JSON.parse(String(row["json"])) as RoutineException;
    return { date: String(row["date"]), slots: stored.slots };
  });
}

function readSchedule(db: ReturnType<typeof openDatabase>): ScheduleEntry[] {
  return (
    db
      .prepare("SELECT target_id, question, due_at, retrievals, archived FROM schedule ORDER BY target_id")
      .all() as Row[]
  ).map((row) => ({
    targetId: String(row["target_id"]),
    question: String(row["question"]),
    dueAt: String(row["due_at"]),
    retrievals: Number(row["retrievals"]),
    archived: Number(row["archived"]) !== 0,
  }));
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const ENTRY = process.argv[1] === undefined ? null : resolve(process.argv[1]);

if (ENTRY === fileURLToPath(import.meta.url)) {
  try {
    await runCalendarSync();
  } catch (error) {
    console.error(messageOf(error));
    process.exitCode = 1;
  }
}
