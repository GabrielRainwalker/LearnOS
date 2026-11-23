/**
 * S-96: `calendar:sync` against a fake Google API served by `node:http`
 * (docs/specs/S-96.md).
 *
 * The fake server owns `/token`, both calendar reads, event listing and every
 * write, so these tests observe exactly what the script sends. The token and
 * client secret are recognisable strings: none of them may appear in stdout,
 * stderr or a thrown error.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { CALENDAR_ID_KEY, CALENDAR_NAME, runCalendarSync } from "../../scripts/calendar/sync.ts";
import type { ScheduleEntry } from "../../src/core/types.ts";
import { openDatabase } from "../../src/state/db.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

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
  description?: string;
  start: { dateTime: string };
  end: { dateTime: string };
  extendedProperties?: { private?: Record<string, string> };
}

interface FakeCalendar {
  id: string;
  summary: string;
  timeZone?: string;
}

interface FakeGoogle {
  baseUrl: string;
  requests: RecordedRequest[];
  calendars: Map<string, FakeCalendar>;
  events: Map<string, FakeEvent>;
  foreign: FakeEvent[];
  failEvents: boolean;
  close(): Promise<void>;
}

async function startFakeGoogle(): Promise<FakeGoogle> {
  const state = {
    baseUrl: "",
    requests: [] as RecordedRequest[],
    calendars: new Map<string, FakeCalendar>(),
    events: new Map<string, FakeEvent>(),
    foreign: [] as FakeEvent[],
    failEvents: false,
  };

  let sequence = 0;
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const body = await readBody(request);
    state.requests.push({ method: request.method ?? "GET", path: `${url.pathname}${url.search}`, body });

    if (request.method === "POST" && url.pathname === "/token") {
      const form = new URLSearchParams(body);
      if (form.get("grant_type") !== "refresh_token" || form.get("refresh_token") !== REFRESH) {
        sendJson(response, 400, { error: "invalid_grant" });
        return;
      }
      sendJson(response, 200, {
        access_token: NEW_ACCESS,
        expires_in: 3600,
        token_type: "Bearer",
        scope: "https://www.googleapis.com/auth/calendar.app.created",
      });
      return;
    }

    if (request.method === "POST" && url.pathname === "/calendar/v3/calendars") {
      const payload = JSON.parse(body) as { summary?: string; timeZone?: string };
      sequence += 1;
      const id = `cal-${sequence}`;
      const calendar: FakeCalendar = { id, summary: payload.summary ?? "" };
      if (payload.timeZone !== undefined) calendar.timeZone = payload.timeZone;
      state.calendars.set(id, calendar);
      sendJson(response, 200, calendar);
      return;
    }

    const calendarMatch = /^\/calendar\/v3\/calendars\/([^/]+)$/.exec(url.pathname);
    if (request.method === "GET" && calendarMatch) {
      const calendar = state.calendars.get(decodeURIComponent(calendarMatch[1] ?? ""));
      if (calendar === undefined) {
        sendJson(response, 404, { error: { code: 404, message: "Not Found" } });
        return;
      }
      sendJson(response, 200, calendar);
      return;
    }

    const eventsMatch = /^\/calendar\/v3\/calendars\/([^/]+)\/events$/.exec(url.pathname);
    if (eventsMatch) {
      const calendar = state.calendars.get(decodeURIComponent(eventsMatch[1] ?? ""));
      if (calendar === undefined) {
        sendJson(response, 404, { error: { code: 404, message: "Not Found" } });
        return;
      }
      if (request.method === "GET") {
        if (state.failEvents) {
          sendJson(response, 500, { error: { code: 500, message: "backend error" } });
          return;
        }
        sendJson(response, 200, { items: [...state.events.values(), ...state.foreign] });
        return;
      }
      if (request.method === "POST") {
        if (state.failEvents) {
          sendJson(response, 500, { error: { code: 500, message: "backend error" } });
          return;
        }
        const payload = JSON.parse(body) as Omit<FakeEvent, "id">;
        sequence += 1;
        const id = `evt-${sequence}`;
        const event: FakeEvent = { ...payload, id };
        state.events.set(id, event);
        sendJson(response, 200, event);
        return;
      }
    }

    const eventMatch = /^\/calendar\/v3\/calendars\/([^/]+)\/events\/([^/]+)$/.exec(url.pathname);
    if (eventMatch) {
      const eventId = decodeURIComponent(eventMatch[2] ?? "");
      const found = state.events.get(eventId);
      if (found === undefined) {
        sendJson(response, 404, { error: { code: 404, message: "Not Found" } });
        return;
      }
      if (state.failEvents) {
        sendJson(response, 500, { error: { code: 500, message: "backend error" } });
        return;
      }
      if (request.method === "PATCH") {
        const payload = JSON.parse(body) as Partial<FakeEvent>;
        const updated: FakeEvent = { ...found, ...payload, id: eventId };
        state.events.set(eventId, updated);
        sendJson(response, 200, updated);
        return;
      }
      if (request.method === "DELETE") {
        state.events.delete(eventId);
        response.writeHead(204);
        response.end();
        return;
      }
    }

    sendJson(response, 404, { error: { code: 404, message: "Not Found" } });
  });

  await listen(server);
  const address = server.address() as AddressInfo;
  return {
    get baseUrl() {
      return `http://127.0.0.1:${address.port}`;
    },
    requests: state.requests,
    calendars: state.calendars,
    events: state.events,
    foreign: state.foreign,
    get failEvents() {
      return state.failEvents;
    },
    set failEvents(value: boolean) {
      state.failEvents = value;
    },
    close: () =>
      new Promise<void>((done) => {
        server.close(() => done());
      }),
  };
}

function listen(server: Server): Promise<void> {
  return new Promise((done, failed) => {
    server.once("error", failed);
    server.listen(0, "127.0.0.1", () => done());
  });
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((done, failed) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => {
      body += chunk;
    });
    request.on("end", () => done(body));
    request.on("error", failed);
  });
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

function entry(targetId: string, dueAt: string): ScheduleEntry {
  return {
    targetId,
    question: `Qual é o valor de 2θ do alvo secreto-${targetId}?`,
    dueAt,
    retrievals: 0,
    archived: false,
  };
}

const DAILY_ROUTINE = {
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

function seedProfile(entries: readonly ScheduleEntry[]): string {
  const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s96-"));
  const dir = join(dataDir, "profiles", "default");
  mkdirSync(dir, { recursive: true });

  const db = openDatabase(join(dir, "learner.sqlite"));
  try {
    db.prepare("INSERT INTO routine (id, json) VALUES (1, ?)").run(JSON.stringify(DAILY_ROUTINE));
    const insert = db.prepare(
      "INSERT INTO schedule (target_id, question, due_at, retrievals, archived) VALUES (?, ?, ?, ?, ?)",
    );
    for (const item of entries) {
      insert.run(item.targetId, item.question, item.dueAt, item.retrievals, item.archived ? 1 : 0);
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

function envFor(dataDir: string, fake: FakeGoogle): Record<string, string> {
  return {
    LEARNING_OS_DATA_DIR: dataDir,
    LEARNING_OS_GOOGLE_API_BASE: fake.baseUrl,
    LEARNING_OS_TZ: "UTC",
  };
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

function calendarWrites(fake: FakeGoogle): RecordedRequest[] {
  return fake.requests.filter(
    (request) => request.path.startsWith("/calendar/v3") && request.method !== "GET" && request.method !== "HEAD",
  );
}

function runCli(env: Record<string, string>): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((done, failed) => {
    const child = spawn(process.execPath, ["--import", "tsx", "scripts/calendar/sync.ts"], {
      cwd: ROOT,
      env: { ...process.env, ...env },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", failed);
    child.on("close", (code) => done({ code, stdout, stderr }));
  });
}

describe("S-96 calendar sync", () => {
  it("first sync creates the dedicated calendar and one event per entry", async (t) => {
    const fake = await startFakeGoogle();
    const dataDir = seedProfile([
      entry("alpha", "2026-11-12T07:00:00.000Z"),
      entry("beta", "2026-11-14T20:00:00.000Z"),
    ]);
    t.after(async () => {
      await fake.close();
      rmSync(dataDir, { recursive: true, force: true });
    });

    const lines: string[] = [];
    const result = await runCalendarSync({
      env: envFor(dataDir, fake),
      stdout: (line) => lines.push(line),
    });

    assert.deepEqual(lines, ["2 criados, 0 atualizados, 0 removidos"]);
    assert.equal(result.created, 2);
    assert.equal(result.calendarId, "cal-1");
    assert.equal(storedCalendarId(dataDir), "cal-1", "the calendar id lives in settings");

    const calendar = fake.calendars.get("cal-1");
    assert.equal(calendar?.summary, CALENDAR_NAME);
    assert.equal(fake.events.size, 2);

    const created = [...fake.events.values()];
    assert.deepEqual(created.map((event) => event.extendedProperties?.private?.["learningOsKey"]).sort(), [
      "learning-os:alpha",
      "learning-os:beta",
    ]);
    for (const event of created) {
      assert.equal(event.extendedProperties?.private?.["learningOs"], "1");
      assert.equal(event.description?.includes("secreto-"), false, "the question never leaves the store");
    }
  });

  it("a second sync makes no write request", async (t) => {
    const fake = await startFakeGoogle();
    const dataDir = seedProfile([
      entry("alpha", "2026-11-12T07:00:00.000Z"),
      entry("beta", "2026-11-14T20:00:00.000Z"),
    ]);
    t.after(async () => {
      await fake.close();
      rmSync(dataDir, { recursive: true, force: true });
    });

    const env = envFor(dataDir, fake);
    await runCalendarSync({ env, stdout: () => {} });
    const writesAfterFirst = calendarWrites(fake).length;
    assert.equal(writesAfterFirst, 3, "one calendar create plus two event creates");

    const lines: string[] = [];
    const second = await runCalendarSync({ env, stdout: (line) => lines.push(line) });

    assert.deepEqual(lines, ["0 criados, 0 atualizados, 0 removidos"]);
    assert.deepEqual(
      { created: second.created, updated: second.updated, removed: second.removed },
      {
        created: 0,
        updated: 0,
        removed: 0,
      },
    );
    assert.equal(calendarWrites(fake).length, writesAfterFirst, "nothing was written the second time");
    assert.equal(fake.events.size, 2, "the mirror still holds exactly the two events");
    assert.equal(fake.calendars.size, 1, "the calendar is reused, not recreated");
  });

  it("events without the Learning_OS property are never modified or deleted", async (t) => {
    const fake = await startFakeGoogle();
    fake.foreign.push({
      id: "foreign-1",
      summary: "Reunião com Ana",
      description: "compromisso pessoal",
      start: { dateTime: "2026-11-12T12:00:00.000Z" },
      end: { dateTime: "2026-11-12T13:00:00.000Z" },
    });
    const dataDir = seedProfile([entry("alpha", "2026-11-12T07:00:00.000Z")]);
    t.after(async () => {
      await fake.close();
      rmSync(dataDir, { recursive: true, force: true });
    });

    await runCalendarSync({ env: envFor(dataDir, fake), stdout: () => {} });

    assert.equal(fake.foreign.length, 1, "the foreign event survives");
    assert.deepEqual(fake.foreign[0], {
      id: "foreign-1",
      summary: "Reunião com Ana",
      description: "compromisso pessoal",
      start: { dateTime: "2026-11-12T12:00:00.000Z" },
      end: { dateTime: "2026-11-12T13:00:00.000Z" },
    });
    assert.equal(
      fake.requests.some((request) => request.path.includes("foreign-1") || request.body.includes("foreign-1")),
      false,
      "no request ever mentions the foreign event",
    );
    assert.equal(fake.events.size, 1, "only the Learning_OS event was created");
  });

  it("no token or secret appears in stdout, stderr or thrown errors", async (t) => {
    const fake = await startFakeGoogle();
    const dataDir = seedProfile([entry("alpha", "2026-11-12T07:00:00.000Z")]);
    t.after(async () => {
      await fake.close();
      rmSync(dataDir, { recursive: true, force: true });
    });

    const env = envFor(dataDir, fake);
    const stdout: string[] = [];
    await runCalendarSync({ env, stdout: (line) => stdout.push(line) });

    fake.failEvents = true;
    let thrown = "";
    await assert.rejects(runCalendarSync({ env, stdout: (line) => stdout.push(line) }), (error: Error) => {
      thrown = error.message;
      return true;
    });

    const child = await runCli(env);
    assert.equal(child.code, 1, "an HTTP error exits 1");

    const everything = [...stdout, thrown, child.stdout, child.stderr].join("\n");
    for (const secret of SECRETS) {
      assert.equal(everything.includes(secret), false, `a secret leaked: ${secret.slice(0, 8)}…`);
    }
    assert.ok(child.stderr.length > 0, "the CLI reports the failure on stderr");
    assert.equal(child.stdout.trim(), "", "nothing is printed as success");
  });
});
