/**
 * S-101 — V2.4 in `uat:auto`: one routine day, plus the checklist proofs whose
 * own acceptance tests live outside `tests/runtime` and `tests/uat`.
 *
 * The day drives the real harness, the real SQLite stores and the real
 * extension commands through a recording host: the routine is set and a one-day
 * exception is added, the next slot is printed by `/routine` and by the widget,
 * an English vocabulary item is solved with the source closed, `/rubric` stores
 * formative feedback without touching a slot, and `/video open` is refused
 * while the source is closed.
 *
 * `uat:auto` runs only `tests/runtime` and `tests/uat`, so the V2.4 checklist
 * proofs that live in `tests/core` (S-95) and `tests/calendar` (S-96) are
 * re-asserted here under the exact names of those specs. The runner itself is
 * not changed for this spec.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import { CALENDAR_ID_KEY, CALENDAR_NAME, runCalendarSync } from "../../scripts/calendar/sync.ts";
import { type CalendarEvent, planCalendarSync, type SyncOp } from "../../src/core/calendar-sync.ts";
import { nextSlot, type Routine, slotsOn, type Weekday } from "../../src/core/routine.ts";
import type { ScheduleEntry } from "../../src/core/types.ts";
import { dayKey } from "../../src/core/usage.ts";
import { openDatabase } from "../../src/state/db.ts";
import type { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import type { SqliteLearnerStore } from "../../src/state/learner-store.ts";

const TZ = "America/Sao_Paulo";
const DAY_SHORT: Readonly<Record<Weekday, string>> = {
  0: "dom",
  1: "seg",
  2: "ter",
  3: "qua",
  4: "qui",
  5: "sex",
  6: "sáb",
};

const VOCAB_TARGET = "en-vocab-science";
const VOCAB_ANSWER = "photosynthesis";

// --- S-95: the pure calendar plan, in the uat:auto scope --------------------

function scheduleEntry(targetId: string, dueAt: string, archived = false, question?: string): ScheduleEntry {
  return {
    targetId,
    question: question ?? `Qual é o valor de 2θ do alvo secreto-${targetId}?`,
    dueAt,
    retrievals: archived ? 3 : 0,
    archived,
  };
}

function dailySlots(start: string, end: string) {
  return () => [{ start, end }];
}

/** The calendar after applying `ops`: exactly what S-96 would send. */
function applyOps(ops: readonly SyncOp[], existing: readonly CalendarEvent[]): CalendarEvent[] {
  const byKey = new Map(existing.map((event) => [event.key, event]));
  for (const op of ops) {
    if (op.op === "delete") byKey.delete(op.key);
    else byKey.set(op.event.key, op.event);
  }
  return [...byKey.values()];
}

function onlyPlannedEvent(ops: readonly SyncOp[]): CalendarEvent {
  const events = ops.flatMap((op) => (op.op === "delete" ? [] : [op.event]));
  assert.equal(events.length, 1, "the plan writes exactly one event");
  const [event] = events;
  assert.ok(event);
  return event;
}

// --- S-96: the Google mirror against an in-memory fake ----------------------

const CLIENT_ID = "client-id.apps.googleusercontent.com";
// Random at run time: recognisable to the assertions, never a credential in Git.
const CLIENT_SECRET = randomBytes(16).toString("hex");
const OLD_ACCESS = randomBytes(16).toString("hex");
const REFRESH = randomBytes(16).toString("hex");
const NEW_ACCESS = randomBytes(16).toString("hex");
const SECRETS = [CLIENT_SECRET, OLD_ACCESS, REFRESH, NEW_ACCESS];

interface RecordedRequest {
  method: string;
  path: string;
  body: string;
}

interface FakeEvent {
  id: string;
  summary: string;
  description: string;
  start: { dateTime: string };
  end: { dateTime: string };
  extendedProperties?: { private: Record<string, string> };
}

interface FakeGoogle {
  readonly requests: RecordedRequest[];
  readonly calendars: Map<string, { id: string; summary: string }>;
  readonly events: Map<string, FakeEvent>;
  readonly foreign: FakeEvent[];
  failEvents: boolean;
  fetch(input: string, init?: RequestInit): Promise<Response>;
}

function jsonResponse(status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

/** The routes `calendar:sync` uses, kept in memory; no socket is opened. */
function startFakeGoogle(): FakeGoogle {
  const requests: RecordedRequest[] = [];
  const calendars = new Map<string, { id: string; summary: string }>();
  const events = new Map<string, FakeEvent>();
  const foreign: FakeEvent[] = [];
  const state = { failEvents: false };
  let sequence = 0;

  const fetchImpl = async (input: string, init?: RequestInit): Promise<Response> => {
    const url = new URL(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = typeof init?.body === "string" ? init.body : "";
    requests.push({ method, path: `${url.pathname}${url.search}`, body });

    if (method === "POST" && url.pathname === "/token") {
      const form = new URLSearchParams(body);
      if (form.get("grant_type") !== "refresh_token" || form.get("refresh_token") !== REFRESH) {
        return jsonResponse(400, { error: "invalid_grant" });
      }
      return jsonResponse(200, {
        access_token: NEW_ACCESS,
        expires_in: 3600,
        token_type: "Bearer",
        scope: "https://www.googleapis.com/auth/calendar.app.created",
      });
    }

    if (method === "POST" && url.pathname === "/calendar/v3/calendars") {
      const payload = JSON.parse(body) as { summary?: string };
      sequence += 1;
      const calendar = { id: `cal-${sequence}`, summary: payload.summary ?? "" };
      calendars.set(calendar.id, calendar);
      return jsonResponse(200, calendar);
    }

    const calendarMatch = /^\/calendar\/v3\/calendars\/([^/]+)$/.exec(url.pathname);
    if (method === "GET" && calendarMatch) {
      const calendar = calendars.get(decodeURIComponent(calendarMatch[1] ?? ""));
      return calendar === undefined
        ? jsonResponse(404, { error: { code: 404, message: "Not Found" } })
        : jsonResponse(200, calendar);
    }

    const eventsMatch = /^\/calendar\/v3\/calendars\/([^/]+)\/events$/.exec(url.pathname);
    if (eventsMatch) {
      const calendar = calendars.get(decodeURIComponent(eventsMatch[1] ?? ""));
      if (calendar === undefined) return jsonResponse(404, { error: { code: 404, message: "Not Found" } });
      if (state.failEvents) return jsonResponse(500, { error: { code: 500, message: "backend error" } });
      if (method === "GET") return jsonResponse(200, { items: [...events.values(), ...foreign] });
      if (method === "POST") {
        const payload = JSON.parse(body) as Omit<FakeEvent, "id">;
        sequence += 1;
        const event: FakeEvent = { ...payload, id: `evt-${sequence}` };
        events.set(event.id, event);
        return jsonResponse(200, event);
      }
    }

    const eventMatch = /^\/calendar\/v3\/calendars\/([^/]+)\/events\/([^/]+)$/.exec(url.pathname);
    if (eventMatch) {
      const eventId = decodeURIComponent(eventMatch[2] ?? "");
      const found = events.get(eventId);
      if (found === undefined) return jsonResponse(404, { error: { code: 404, message: "Not Found" } });
      if (state.failEvents) return jsonResponse(500, { error: { code: 500, message: "backend error" } });
      if (method === "PATCH") {
        const updated = { ...found, ...(JSON.parse(body) as Partial<FakeEvent>), id: eventId } as FakeEvent;
        events.set(eventId, updated);
        return jsonResponse(200, updated);
      }
      if (method === "DELETE") {
        events.delete(eventId);
        return new Response(null, { status: 204 });
      }
    }

    return jsonResponse(404, { error: { code: 404, message: "Not Found" } });
  };

  return {
    requests,
    calendars,
    events,
    foreign,
    get failEvents() {
      return state.failEvents;
    },
    set failEvents(value: boolean) {
      state.failEvents = value;
    },
    fetch: fetchImpl,
  };
}

const DAILY_ROUTINE: Routine = {
  week: {
    0: [{ start: "09:00", end: "10:00" }],
    1: [{ start: "09:00", end: "10:00" }],
    2: [{ start: "09:00", end: "10:00" }],
    3: [{ start: "09:00", end: "10:00" }],
    4: [{ start: "09:00", end: "10:00" }],
    5: [{ start: "09:00", end: "10:00" }],
    6: [{ start: "09:00", end: "10:00" }],
  },
  timeZone: "UTC",
};

/** A learner profile with a routine, a schedule and a connected Google token. */
function seedCalendarProfile(entries: readonly ScheduleEntry[]): string {
  const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s101-calendar-"));
  const dir = join(dataDir, "profiles", "default");
  mkdirSync(dir, { recursive: true });

  const db = openDatabase(join(dir, "learner.sqlite"));
  try {
    db.prepare("INSERT INTO routine (id, json) VALUES (1, ?)").run(JSON.stringify(DAILY_ROUTINE));
    const insert = db.prepare(
      "INSERT INTO schedule (target_id, question, due_at, retrievals, archived) VALUES (?, ?, ?, ?, ?)",
    );
    for (const entry of entries) {
      insert.run(entry.targetId, entry.question, entry.dueAt, entry.retrievals, entry.archived ? 1 : 0);
    }
  } finally {
    db.close();
  }

  writeFileSync(
    join(dir, "google-oauth-client.json"),
    JSON.stringify({
      installed: {
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        redirect_uris: ["http://127.0.0.1"],
      },
    }),
  );
  writeFileSync(
    join(dir, "google-oauth-token.json"),
    JSON.stringify({ access_token: OLD_ACCESS, refresh_token: REFRESH, token_type: "Bearer" }),
    { mode: 0o600 },
  );
  return dataDir;
}

function calendarEnv(dataDir: string): Record<string, string> {
  return {
    LEARNING_OS_DATA_DIR: dataDir,
    LEARNING_OS_GOOGLE_API_BASE: "http://fake-google.test",
    LEARNING_OS_TZ: "UTC",
  };
}

function calendarWrites(fake: FakeGoogle): RecordedRequest[] {
  return fake.requests.filter(
    (request) => request.path.startsWith("/calendar/v3") && request.method !== "GET" && request.method !== "HEAD",
  );
}

function storedCalendarId(dataDir: string): string | null {
  const db = openDatabase(join(dataDir, "profiles", "default", "learner.sqlite"));
  try {
    const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(CALENDAR_ID_KEY);
    return row === undefined ? null : String(row["value"]);
  } finally {
    db.close();
  }
}

// --- the routine day -------------------------------------------------------

interface Paths {
  dataDir: string;
  profile: string;
  dir: string;
  learnerDb: string;
  evidenceDb: string;
  sourcesDir: string;
  figuresDir: string;
  notesDir: string;
  backupsDir: string;
  catalogDir: string;
  profileLocked: boolean;
}

interface StoresModule {
  resolveDataPaths(env: Record<string, string | undefined>): Paths;
  openStores(paths: Paths): { store: SqliteLearnerStore; evidence: SqliteEvidenceStore };
}

interface WidgetModule {
  refreshUi(rt: unknown, ctx: unknown): void;
}

interface CommandDefinition {
  description?: string;
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

interface DayRuntime {
  pi: {
    registerCommand(name: string, definition: CommandDefinition): void;
    sendUserMessage(text: string): void;
    sendMessage(...args: unknown[]): void;
    on(event: string, handler: (event: unknown, ctx: unknown) => unknown): void;
  };
  paths: Paths;
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: { harness: HarnessLike; target: { targetId: string } } | null;
  refreshUi(ctx: unknown): void;
}

interface HarnessLike {
  snapshot(): {
    sessionId: string;
    phase: string;
    sourceVisibility: string;
    hintLevel: string;
    slots: Array<{ slot: string }>;
    attempts: Array<{ attemptId: string; hintLevel: string; sourceVisibility: string; production: string }>;
  };
  closeSource(): void;
  submitAttempt(production: string): {
    verification: { ok: boolean };
    attempt: { hintLevel: string; sourceVisibility: string };
    slotFilled: string | null;
  };
}

interface DayContext {
  dir: string;
  rt: DayRuntime;
  commands: Map<string, CommandDefinition>;
  ctx: unknown;
  notifications: string[];
  widgets: string[][];
  sent: string[];
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  recordFile: string;
  rubricCalls: () => number;
}

interface RubricStub {
  ctx: unknown;
  calls(): number;
}

const RUBRIC_SCORES = {
  rubricId: "writing-basic",
  scores: [
    { criterionId: "task", score: 2, justification: "Responde ao pedido." },
    { criterionId: "organization", score: 1, justification: "Ordem parcial, sem fecho." },
    { criterionId: "language", score: 2, justification: "Poucos desvios para o nível." },
  ],
};

/** A stub rubric helper: one completion, its request counted, no network. */
function stubRubric(): RubricStub {
  const model = {
    provider: "stub",
    id: "rubric",
    api: "stub-rubric",
    name: "Stub rubric helper",
    cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
  };
  let calls = 0;
  const ctx = {
    hasUI: false,
    cwd: process.cwd(),
    ui: { setStatus: () => {}, setWidget: () => {}, notify: () => {} },
    modelRegistry: {
      find(provider: string, modelId: string) {
        return provider === "stub" && modelId === "rubric" ? model : undefined;
      },
      async complete() {
        calls += 1;
        return {
          role: "assistant",
          api: model.api,
          provider: model.provider,
          model: model.id,
          content: [{ type: "text", text: JSON.stringify(RUBRIC_SCORES) }],
          usage: {
            input: 100,
            output: 50,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 150,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.25 },
          },
          stopReason: "stop",
          timestamp: Date.now(),
        };
      },
    },
  };
  return { ctx, calls: () => calls };
}

function addDays(from: string, days: number): string {
  const [year, month, day] = from.split("-").map(Number);
  const shifted = new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1) + days * 24 * 60 * 60 * 1000);
  return shifted.toISOString().slice(0, 10);
}

function weekdayOf(date: string): Weekday {
  return new Date(`${date}T00:00:00.000Z`).getUTCDay() as Weekday;
}

async function loadModule<T>(path: string): Promise<T> {
  const url = new URL(`../../extensions/learning-os/${path}`, import.meta.url).href;
  return (await import(url)) as T;
}

async function command(context: DayContext, name: string, args: string): Promise<void> {
  const definition = context.commands.get(name);
  assert.ok(definition, `/${name} is registered`);
  await definition.handler(args, context.ctx);
}

const savedEnv = {
  tz: process.env["LEARNING_OS_TZ"],
  opener: process.env["LEARNING_OS_FIGURE_OPENER"],
  openerRecord: process.env["LEARNING_OS_FIGURE_OPENER_RECORD"],
};

before(() => {
  process.env["LEARNING_OS_TZ"] = TZ;
});

after(() => {
  for (const [name, value] of [
    ["LEARNING_OS_TZ", savedEnv.tz],
    ["LEARNING_OS_FIGURE_OPENER", savedEnv.opener],
    ["LEARNING_OS_FIGURE_OPENER_RECORD", savedEnv.openerRecord],
  ] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

async function withDayRuntime(run: (context: DayContext) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learning-os-s101-day-"));
  const recordFile = join(dir, "opened.txt");
  const opener = join(dir, "record-opener.sh");
  writeFileSync(opener, '#!/bin/sh\nprintf \'%s\' "$1" > "$LEARNING_OS_FIGURE_OPENER_RECORD"\n');
  chmodSync(opener, 0o755);
  process.env["LEARNING_OS_FIGURE_OPENER"] = opener;
  process.env["LEARNING_OS_FIGURE_OPENER_RECORD"] = recordFile;

  const stores = await loadModule<StoresModule>("stores.ts");
  const paths = stores.resolveDataPaths({ LEARNING_OS_DATA_DIR: dir, LEARNING_OS_PROFILE_DIR: dir });
  const handles = stores.openStores(paths);
  const widget = await loadModule<WidgetModule>("widget.ts");

  const commands = new Map<string, CommandDefinition>();
  const notifications: string[] = [];
  const widgets: string[][] = [];
  const sent: string[] = [];
  const helper = stubRubric();
  const ctx = {
    ...(helper.ctx as Record<string, unknown>),
    hasUI: true,
    ui: {
      setStatus: () => {},
      setWidget: (_key: string, lines: string[]) => {
        widgets.push([...lines]);
      },
      notify: (message: string) => {
        notifications.push(message);
      },
    },
  };

  const rt: DayRuntime = {
    pi: {
      registerCommand(name, definition) {
        commands.set(name, definition);
      },
      sendUserMessage(text) {
        sent.push(text);
      },
      sendMessage() {},
      on() {},
    },
    paths,
    store: handles.store,
    evidence: handles.evidence,
    session: null,
    refreshUi: () => {},
  };
  rt.refreshUi = (context) => widget.refreshUi(rt, context);

  try {
    for (const lane of ["commands/data/index.ts", "commands/sources/index.ts", "commands/adaptive/index.ts"]) {
      const registry = await loadModule<Record<string, unknown>>(lane);
      const register =
        (registry["registerDataCommands"] as ((runtime: unknown) => void) | undefined) ??
        (registry["registerSourcesCommands"] as ((runtime: unknown) => void) | undefined) ??
        (registry["registerAdaptiveCommands"] as ((runtime: unknown) => void) | undefined);
      assert.ok(register, `${lane} exposes its lane registry`);
      register(rt);
    }
    for (const name of ["study", "close"]) {
      const module = await loadModule<{ register: (runtime: unknown) => void }>(`commands/${name}.ts`);
      module.register(rt);
    }

    await run({
      dir,
      rt,
      commands,
      ctx,
      notifications,
      widgets,
      sent,
      store: handles.store,
      evidence: handles.evidence,
      recordFile,
      rubricCalls: helper.calls,
    });
  } finally {
    handles.store.close();
    handles.evidence.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("S-101 — V2.4 in uat:auto", () => {
  it("a routine day: routine set, exception today, next slot shown, vocabulary item solved, rubric feedback formative, video refused while closed", async () => {
    await withDayRuntime(async (context) => {
      const { rt, store, notifications, widgets } = context;

      // 1. The profile has a week; today's exception overrides today only, and
      // `/routine` prints the exception, the week and the next session.
      await command(context, "routine", "");
      assert.match(notifications.at(-1) ?? "", /nenhuma rotina configurada/);
      for (const day of ["dom", "seg", "ter", "qua", "qui", "sex", "sab"]) {
        await command(context, "routine", `set ${day} 00:00-23:59`);
      }
      const today = dayKey(new Date().toISOString(), TZ);
      await command(context, "routine", `exception ${today} 00:00-23:58`);
      assert.deepEqual(store.routineExceptions(), [{ date: today, slots: [{ start: "00:00", end: "23:58" }] }]);
      const routine = store.getRoutine();
      assert.ok(routine, "the routine is stored");
      assert.equal(routine.timeZone, TZ);
      assert.deepEqual(routine.week[weekdayOf(today)], [{ start: "00:00", end: "23:59" }], "the week is unchanged");
      assert.deepEqual(slotsOn(routine, store.routineExceptions(), today), [{ start: "00:00", end: "23:58" }]);
      const tomorrow = addDays(today, 1);
      assert.deepEqual(
        slotsOn(routine, store.routineExceptions(), tomorrow),
        [{ start: "00:00", end: "23:59" }],
        "the exception changes only its own date",
      );

      await command(context, "routine", "");
      const shown = notifications.at(-1) ?? "";
      assert.ok(shown.includes(`Exceções a partir de hoje:\n  ${today}  00:00-23:58`), "the exception is listed");
      const next = nextSlot(routine, store.routineExceptions(), new Date());
      assert.ok(next, "the routine has a next slot");
      assert.equal(
        shown.split("\n").at(-1),
        `próxima sessão: ${DAY_SHORT[weekdayOf(next.date)]} ${next.date} ${next.slot.start}`,
      );

      rt.refreshUi(context.ctx);
      const expectedLine = `próxima sessão: ${DAY_SHORT[weekdayOf(next.date)]} ${next.slot.start} · 0 revisões vencidas`;
      assert.equal(
        (widgets.at(-1) ?? []).find((line) => line.startsWith("próxima sessão:")),
        expectedLine,
      );

      // 2. The vocabulary target opens with the source visible.
      await command(context, "study", `${VOCAB_TARGET} --pack language.en`);
      const session = rt.session;
      assert.ok(session, "the study command bound the target");
      assert.equal(session.target.targetId, VOCAB_TARGET);
      assert.match(context.sent.at(-1) ?? "", /en-vocab-science/);
      assert.equal(session.harness.snapshot().phase, "Target");
      assert.equal(session.harness.snapshot().sourceVisibility, "visible");

      // 3. The video segment is evidence added while the source is visible; it
      // is not downloaded or opened by `add`.
      await command(
        context,
        "video",
        'add https://www.youtube.com/watch?v=abc123 1:00-2:30 --title "Photosynthesis" --prov "Canal X" ' +
          `--target ${VOCAB_TARGET}`,
      );
      const added = /segmento (video-[0-9a-f-]+) adicionado/.exec(notifications.at(-1) ?? "");
      assert.ok(added, `the segment was added: ${notifications.at(-1) ?? ""}`);
      const segmentId = added[1] ?? "";
      assert.equal(existsSync(context.recordFile), false, "adding a segment downloads nothing and opens nothing");

      // 4. Closing the source is the real closed attempt; the video is source
      // material and is refused, so nothing reaches the browser.
      await command(context, "close", "");
      assert.equal(session.harness.snapshot().phase, "ClosedAttempt");
      assert.equal(session.harness.snapshot().sourceVisibility, "hidden");
      await command(context, "video", `open ${segmentId}`);
      assert.match(notifications.at(-1) ?? "", /fonte fechada — o vídeo volta quando a fonte reabrir/);
      assert.equal(existsSync(context.recordFile), false, "nothing was opened while the source is closed");

      // 5. The unaided answer is verified by the pack and fills exactly the
      // closed production slot.
      const outcome = session.harness.submitAttempt(VOCAB_ANSWER);
      assert.equal(outcome.verification.ok, true);
      assert.equal(outcome.attempt.hintLevel, "none");
      assert.equal(outcome.attempt.sourceVisibility, "hidden");
      assert.equal(outcome.slotFilled, "closed_production");
      assert.deepEqual(
        session.harness.snapshot().slots.map((slot) => slot.slot),
        ["closed_production"],
      );

      // 6. The rubric grades that recorded answer and stores formative feedback;
      // no slot, attempt or diagnosis changes.
      const before = session.harness.snapshot();
      await command(context, "rubric", "--model stub/rubric");
      await command(context, "rubric", "writing-basic");
      assert.equal(context.rubricCalls(), 1, "one helper completion");
      const after = session.harness.snapshot();
      assert.deepEqual(after.slots, before.slots, "formative feedback fills no slot");
      assert.equal(after.attempts.length, before.attempts.length, "feedback is not an attempt");
      assert.equal(after.phase, before.phase, "feedback changes no phase");

      const feedback = store.listRubricFeedback();
      assert.equal(feedback.length, 1);
      const graded = feedback[0];
      assert.ok(graded);
      assert.equal(graded.rubricId, "writing-basic");
      assert.equal(graded.label, "formativa");
      assert.equal(graded.total, 5);
      assert.equal(graded.max, 6);
      assert.equal(graded.attemptId, before.attempts[0]?.attemptId);
      assert.equal(graded.answer, VOCAB_ANSWER);
      assert.match(notifications.at(-1) ?? "", /nota: 5\/6 \(formativa — não oficial\)/);
    });
  });

  // --- S-95 proofs, copied from `tests/core/calendar-sync.test.ts` ----------

  it("applying the plan and planning again yields no operation", () => {
    const alpha = scheduleEntry("alpha", "2026-11-12T07:00:00.000Z");
    const beta = scheduleEntry("beta", "2026-11-14T20:00:00.000Z");
    const entries = [alpha, beta];
    const slotsFor = dailySlots("09:00", "10:00");

    const first = planCalendarSync(entries, slotsFor, [], "UTC");
    assert.equal(first.length, 2);
    assert.ok(
      first.every((op) => op.op === "create"),
      "an empty calendar gets only creates",
    );

    const calendar = applyOps(first, []);
    assert.deepEqual(planCalendarSync(entries, slotsFor, calendar, "UTC"), []);

    const moved = [scheduleEntry("alpha", "2026-11-13T07:00:00.000Z"), beta];
    const second = planCalendarSync(moved, slotsFor, calendar, "UTC");
    assert.deepEqual(
      second.map((op) => op.op),
      ["update"],
    );
    assert.deepEqual(planCalendarSync(moved, slotsFor, applyOps(second, calendar), "UTC"), []);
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
      [scheduleEntry("old-target", "2026-11-12T07:00:00.000Z", true)],
      dailySlots("09:00", "10:00"),
      existing,
      "UTC",
    );
    assert.deepEqual(plan, [{ op: "delete", key: "learning-os:old-target" }]);
    assert.deepEqual(applyOps(plan, existing), [foreign], "the foreign event survives untouched");
  });

  it("the event description never contains the retrieval question", () => {
    const target = scheduleEntry("ponder-bragg-2theta", "2026-11-12T07:00:00.000Z");
    const event = onlyPlannedEvent(planCalendarSync([target], dailySlots("09:00", "10:00"), [], "UTC"));

    assert.equal(event.key, "learning-os:ponder-bragg-2theta");
    assert.equal(event.title, "Revisão: ponder-bragg-2theta");
    assert.ok(event.description.includes("abra o Learning_OS e use /retrieve"));
    assert.equal(event.description.includes(target.question), false);
    assert.equal(event.description.includes("segredo-"), false, "no fragment of the question leaks");
  });

  it("events are placed in the first routine slot on or after the due date", () => {
    const slotsFor = (date: string) =>
      date === "2026-11-12"
        ? [
            { start: "09:00", end: "10:00" },
            { start: "14:00", end: "15:00" },
          ]
        : date === "2026-11-13"
          ? [{ start: "09:00", end: "10:00" }]
          : [];

    const early = onlyPlannedEvent(
      planCalendarSync([scheduleEntry("early", "2026-11-12T07:00:00.000Z")], slotsFor, [], "UTC"),
    );
    assert.equal(early.start, "2026-11-12T09:00:00.000Z");
    assert.equal(early.end, "2026-11-12T10:00:00.000Z");

    const between = onlyPlannedEvent(
      planCalendarSync([scheduleEntry("between", "2026-11-12T11:30:00.000Z")], slotsFor, [], "UTC"),
    );
    assert.equal(between.start, "2026-11-12T14:00:00.000Z");

    const exact = onlyPlannedEvent(
      planCalendarSync([scheduleEntry("exact", "2026-11-12T14:00:00.000Z")], slotsFor, [], "UTC"),
    );
    assert.equal(exact.start, "2026-11-12T14:00:00.000Z", "on or after, not only after");

    const late = onlyPlannedEvent(
      planCalendarSync([scheduleEntry("late", "2026-11-12T16:00:00.000Z")], slotsFor, [], "UTC"),
    );
    assert.equal(late.start, "2026-11-13T09:00:00.000Z");

    const zoned = onlyPlannedEvent(
      planCalendarSync(
        [scheduleEntry("zoned", "2026-11-12T11:00:00.000Z")],
        dailySlots("09:00", "10:00"),
        [],
        "America/Sao_Paulo",
      ),
    );
    assert.equal(zoned.start, "2026-11-12T12:00:00.000Z");

    const fallback = onlyPlannedEvent(
      planCalendarSync([scheduleEntry("no-routine", "2026-11-12T07:00:00.000Z")], () => [], [], "UTC"),
    );
    assert.equal(fallback.start, "2026-11-12T07:30:00.000Z");
  });

  // --- S-96 proofs, copied from `tests/calendar/sync.test.ts` ---------------

  it("first sync creates the dedicated calendar and one event per entry", async () => {
    const fake = startFakeGoogle();
    const dataDir = seedCalendarProfile([
      scheduleEntry("alpha", "2026-11-12T07:00:00.000Z"),
      scheduleEntry("beta", "2026-11-14T20:00:00.000Z"),
    ]);
    try {
      const lines: string[] = [];
      const result = await runCalendarSync({
        env: calendarEnv(dataDir),
        fetchImpl: fake.fetch,
        stdout: (line) => lines.push(line),
      });

      assert.deepEqual(lines, ["2 criados, 0 atualizados, 0 removidos"]);
      assert.equal(result.created, 2);
      assert.equal(result.calendarId, "cal-1");
      assert.equal(storedCalendarId(dataDir), "cal-1", "the calendar id lives in settings");
      assert.equal(fake.calendars.get("cal-1")?.summary, CALENDAR_NAME);
      assert.equal(fake.events.size, 2);

      const created = [...fake.events.values()];
      assert.deepEqual(created.map((event) => event.extendedProperties?.private?.["learningOsKey"]).sort(), [
        "learning-os:alpha",
        "learning-os:beta",
      ]);
      for (const event of created) {
        assert.equal(event.extendedProperties?.private?.["learningOs"], "1");
        assert.equal(event.description.includes("secreto-"), false, "the question never leaves the store");
      }
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("a second sync makes no write request", async () => {
    const fake = startFakeGoogle();
    const dataDir = seedCalendarProfile([
      scheduleEntry("alpha", "2026-11-12T07:00:00.000Z"),
      scheduleEntry("beta", "2026-11-14T20:00:00.000Z"),
    ]);
    try {
      const env = calendarEnv(dataDir);
      await runCalendarSync({ env, fetchImpl: fake.fetch, stdout: () => {} });
      const writesAfterFirst = calendarWrites(fake).length;
      assert.equal(writesAfterFirst, 3, "one calendar create plus two event creates");

      const lines: string[] = [];
      const second = await runCalendarSync({ env, fetchImpl: fake.fetch, stdout: (line) => lines.push(line) });
      assert.deepEqual(lines, ["0 criados, 0 atualizados, 0 removidos"]);
      assert.equal(second.created, 0);
      assert.equal(second.updated, 0);
      assert.equal(second.removed, 0);
      assert.equal(calendarWrites(fake).length, writesAfterFirst, "nothing was written the second time");
      assert.equal(fake.events.size, 2, "the mirror still holds exactly the two events");
      assert.equal(fake.calendars.size, 1, "the calendar is reused, not recreated");
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("events without the Learning_OS property are never modified or deleted", async () => {
    const fake = startFakeGoogle();
    fake.foreign.push({
      id: "foreign-1",
      summary: "Reunião com Ana",
      description: "compromisso pessoal",
      start: { dateTime: "2026-11-12T12:00:00.000Z" },
      end: { dateTime: "2026-11-12T13:00:00.000Z" },
    });
    const dataDir = seedCalendarProfile([scheduleEntry("alpha", "2026-11-12T07:00:00.000Z")]);
    try {
      await runCalendarSync({ env: calendarEnv(dataDir), fetchImpl: fake.fetch, stdout: () => {} });

      assert.equal(fake.foreign.length, 1, "the foreign event survives");
      assert.equal(
        fake.requests.some((request) => request.path.includes("foreign-1") || request.body.includes("foreign-1")),
        false,
        "no request ever mentions the foreign event",
      );
      assert.equal(fake.events.size, 1, "only the Learning_OS event was created");
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("no token or secret appears in stdout, stderr or thrown errors", async () => {
    const fake = startFakeGoogle();
    const dataDir = seedCalendarProfile([scheduleEntry("alpha", "2026-11-12T07:00:00.000Z")]);
    try {
      const env = calendarEnv(dataDir);
      const stdout: string[] = [];
      await runCalendarSync({ env, fetchImpl: fake.fetch, stdout: (line) => stdout.push(line) });

      fake.failEvents = true;
      let thrown = "";
      await assert.rejects(
        runCalendarSync({ env, fetchImpl: fake.fetch, stdout: (line) => stdout.push(line) }),
        (error: Error) => {
          thrown = error.message;
          return true;
        },
      );

      const everything = [...stdout, thrown].join("\n");
      for (const secret of SECRETS) {
        assert.equal(everything.includes(secret), false, `a secret leaked: ${secret.slice(0, 8)}…`);
      }
      assert.ok(thrown.length > 0, "the failure is reported");
      assert.equal(stdout.length, 1, "the failed run printed no success line");
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
