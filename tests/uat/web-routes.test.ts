/**
 * S-116 — trilha W: the web server is loopback-only, token-gated, and no route
 * bypasses the harness.
 *
 * The S-110 and S-112 proofs live in `tests/web`; `uat:auto` runs only
 * `tests/runtime` and `tests/uat`, so their exact acceptance-test names are
 * re-asserted here. The route audit enumerates `WEB_ROUTES` (exported by
 * `web/server.ts` in this spec) and proves each row: a read-only GET that
 * obeys the closure, or the two actions that go through Pi. Pi and NAPS2 are
 * small fake executables; no model and no network are involved.
 */
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { get as httpGet, request as httpRequest, type IncomingHttpHeaders, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, it } from "node:test";

import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { ensureProfile, type ProfilePaths, profilePaths, setActiveProfile } from "../../src/state/profiles.ts";
import { type RunningWebServer, startWebServer, WEB_ROUTES, WEB_STATE_FILE } from "../../web/server.ts";
import { writePdf } from "../fixtures/pdf/make-pdf.ts";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2ZQAAAABJRU5ErkJggg==",
  "base64",
);

const SECRET = "A lei de Bragg relaciona o ângulo de difração ao espaçamento entre planos.";
const SOURCE_ID = "manual";
const ASSET_ID = "manual-p1-1";

const FAKE_NAPS2 = `#!/usr/bin/env node
// Fake NAPS2.Console.exe: writes the PNG where -o points.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
const argv = process.argv.slice(2);
const at = argv.indexOf("-o");
if (at !== -1) {
  const output = argv[at + 1];
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, Buffer.from("${PNG.toString("base64")}", "base64"));
}
`;

interface Fixture {
  dataDir: string;
  paths: ProfilePaths;
  workspace: string;
  cleanup(): void;
}

interface JsonResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: Record<string, unknown>;
  text: string;
}

interface SseFrame {
  event: string;
  data: string;
}

interface EventStream {
  waitFor(event: string, timeoutMs?: number): Promise<SseFrame>;
  close(): void;
}

interface Waiter {
  event: string;
  resolve(frame: SseFrame): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout;
}

const REQUEST_TIMEOUT_MS = 10_000;
const EVENT_TIMEOUT_MS = 5_000;

let tempDir = "";
let fakeNaps2 = "";

before(() => {
  tempDir = mkdtempSync(join(tmpdir(), "learnos-s116-routes-"));
  fakeNaps2 = join(tempDir, "NAPS2.Console.mjs");
  writeFileSync(fakeNaps2, FAKE_NAPS2, "utf8");
  chmodSync(fakeNaps2, 0o755);
});

after(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

function makeFixture(name: string): Fixture {
  const root = join(tempDir, name);
  const dataDir = join(root, "data");
  const workspace = join(root, "workspace");
  const paths = profilePaths(dataDir, "default");
  ensureProfile(paths);
  setActiveProfile(dataDir, "default");
  mkdirSync(workspace, { recursive: true });
  mkdirSync(join(paths.sourcesDir, SOURCE_ID), { recursive: true });
  mkdirSync(join(paths.figuresDir, SOURCE_ID), { recursive: true });

  writePdf(join(paths.sourcesDir, SOURCE_ID, "original.pdf"), [["Primeira pagina do manual."]]);
  writeFileSync(join(paths.figuresDir, SOURCE_ID, "fig.png"), PNG);

  const evidence = new SqliteEvidenceStore(paths.evidenceDb);
  try {
    evidence.addSource({
      sourceId: SOURCE_ID,
      hash: "sha256:manual",
      role: "primary",
      authority: 1,
      lineage: "independent",
      title: "Cristalografia",
      edition: "2ª",
      pages: 1,
    });
    evidence.addBlocks(SOURCE_ID, [
      { blockId: "b-1", locator: "p. 1", verbatim: SECRET, extractionConfidence: "high" },
    ]);
    evidence.addAsset({
      assetId: ASSET_ID,
      figureClass: "original_source_figure",
      file: `${SOURCE_ID}/fig.png`,
      sha256: "sha256:figure",
      sourceId: SOURCE_ID,
      locator: "p. 1, fig. 1",
    });
    evidence.addSynthesisDraft({
      targetId: "ponder-bragg-2theta",
      helperModel: null,
      statements: [
        {
          claimId: "claim-1",
          text: SECRET,
          evidence: [{ sourceId: SOURCE_ID, blockId: "b-1", relation: "supports" }],
        },
      ],
    });
  } finally {
    evidence.close();
  }

  return {
    dataDir,
    paths,
    workspace,
    cleanup(): void {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

/** A fake Pi that records every prompt and answers the three shapes these tests use. */
function writeFakePi(dir: string): string {
  const log = join(dir, "pi.log");
  const script = `#!/usr/bin/env node
// Fake Pi RPC endpoint for tests/uat/web-routes.test.ts.
import { appendFileSync } from "node:fs";
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline = buffer.indexOf("\\n");
  while (newline !== -1) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    if (line.trim().length > 0) handle(line);
    newline = buffer.indexOf("\\n");
  }
});
process.stdin.on("end", () => process.exit(0));

function write(record) {
  process.stdout.write(JSON.stringify(record) + "\\n");
}

function response(command) {
  return {
    id: command.id,
    type: "response",
    command: command.type,
    success: true,
    data: command.type === "prompt" ? { disposition: "started" } : {},
  };
}

function model(provider, id, name) {
  return { provider, id, name, reasoning: true, input: ["text", "image"] };
}

function handle(line) {
  const command = JSON.parse(line);
  if (command.type === "get_available_models") {
    write({
      ...response(command),
      data: {
        models: [model("moonshot", "kimi-k3", "Kimi K3"), model("openrouter", "kimi-k3", "Kimi K3 via OpenRouter")],
      },
    });
    return;
  }
  if (command.type === "get_state") {
    write({ ...response(command), data: { model: model("moonshot", "kimi-k3", "Kimi K3") } });
    return;
  }
  if (command.type === "set_model") {
    write({ ...response(command), data: model(command.provider, command.modelId, command.modelId) });
    return;
  }
  if (command.type !== "prompt") return;
  appendFileSync(${JSON.stringify(log)}, JSON.stringify({ message: command.message }) + "\\n");
  if (command.message === "die") {
    process.stdout.write(JSON.stringify(response(command)) + "\\n", () => process.exit(0));
    return;
  }
  if (command.message === "widget") {
    write({
      type: "extension_ui_request",
      id: "ui-widget",
      method: "setWidget",
      widgetKey: "learning-os",
      widgetLines: ["NOW   Bragg", "GAP   —", "orçamento: US$ 0,00 / US$ 0,50 sessão"],
    });
    write({
      type: "extension_ui_request",
      id: "ui-status",
      method: "setStatus",
      statusKey: "learning-os",
      statusText: "fase=explain · fonte=hidden · hint=none · slots=0/3",
    });
    write(response(command));
    return;
  }
  write({ type: "fake_prompt", command });
  write(response(command));
}
`;
  const path = join(dir, "fake-pi.mjs");
  writeFileSync(path, script, "utf8");
  chmodSync(path, 0o755);
  return path;
}

function writeHarnessState(
  paths: ProfilePaths,
  visibility: "visible" | "hidden",
  phase = "Intervene",
  updatedAt: Date = new Date(),
): void {
  writeFileSync(
    join(paths.dir, WEB_STATE_FILE),
    JSON.stringify({
      phase,
      sourceVisibility: visibility,
      sessionId: "s116-route-session",
      targetId: "ponder-bragg-2theta",
      updatedAt: updatedAt.toISOString(),
    }),
    "utf8",
  );
}

function originOf(running: RunningWebServer): string {
  return `http://127.0.0.1:${running.port}`;
}

async function start(fixture: Fixture, options: { naps2?: boolean } = {}): Promise<RunningWebServer> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  if (options.naps2 === true) env["LEARNING_OS_NAPS2"] = fakeNaps2;
  else delete env["LEARNING_OS_NAPS2"];
  return startWebServer({
    port: 0,
    workspace: fixture.workspace,
    dataDir: fixture.dataDir,
    profileDir: fixture.paths.dir,
    piBin: writeFakePi(fixture.paths.dir),
    env,
  });
}

function jsonRequest(
  origin: string,
  path: string,
  options: { method?: string; token?: string; headers?: Record<string, string>; body?: unknown } = {},
): Promise<JsonResponse> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { ...options.headers };
    if (options.token !== undefined) headers["X-Learning-OS-Token"] = options.token;
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    const request = httpRequest(
      new URL(path, origin),
      { method: options.method ?? "GET", headers },
      (response: IncomingMessage) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          const contentType = response.headers["content-type"] ?? "";
          const body =
            text.length > 0 && contentType.includes("application/json")
              ? (JSON.parse(text) as Record<string, unknown>)
              : {};
          resolve({ status: response.statusCode ?? 0, headers: response.headers, body, text });
        });
      },
    );
    request.setTimeout(REQUEST_TIMEOUT_MS, () => request.destroy(new Error("request timed out")));
    request.on("error", reject);
    request.end(options.body === undefined ? undefined : JSON.stringify(options.body));
  });
}

async function openEvents(origin: string, token: string): Promise<EventStream> {
  const request = httpGet(new URL("/api/events", origin), { headers: { "X-Learning-OS-Token": token } }, () => {
    // The response event below owns the stream.
  });
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    request.once("response", resolve);
    request.once("error", reject);
  });
  assert.equal(response.statusCode, 200, "SSE must accept the token");

  const frames: SseFrame[] = [];
  const waiters: Waiter[] = [];
  let buffer = "";

  const settle = (frame: SseFrame): void => {
    const index = waiters.findIndex((waiter) => waiter.event === frame.event);
    if (index === -1) {
      frames.push(frame);
      return;
    }
    const waiter = waiters[index];
    if (waiter === undefined) return;
    waiters.splice(index, 1);
    clearTimeout(waiter.timer);
    waiter.resolve(frame);
  };

  const fail = (error: Error): void => {
    for (const waiter of waiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  };

  response.setEncoding("utf8");
  response.on("data", (chunk: string) => {
    buffer += chunk;
    let boundary = buffer.indexOf("\n\n");
    while (boundary !== -1) {
      const raw = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const event = /^event: (.+)$/m.exec(raw)?.[1];
      const data = /^data: (.*)$/m.exec(raw)?.[1];
      if (event !== undefined && data !== undefined) settle({ event, data });
      boundary = buffer.indexOf("\n\n");
    }
  });
  response.on("error", fail);
  response.on("end", () => fail(new Error("event stream ended")));

  return {
    waitFor(event: string, timeoutMs = EVENT_TIMEOUT_MS): Promise<SseFrame> {
      const index = frames.findIndex((frame) => frame.event === event);
      if (index !== -1) return Promise.resolve(frames.splice(index, 1)[0] as SseFrame);
      return new Promise<SseFrame>((resolve, reject) => {
        const timer = setTimeout(() => {
          const at = waiters.findIndex((waiter) => waiter.event === event);
          if (at !== -1) waiters.splice(at, 1);
          reject(new Error(`timed out waiting for SSE event "${event}"`));
        }, timeoutMs);
        waiters.push({ event, resolve, reject, timer });
      });
    },
    close(): void {
      request.destroy();
      response.destroy();
    },
  };
}

function promptLog(paths: ProfilePaths): { message: string }[] {
  try {
    return readFileSync(join(paths.dir, "pi.log"), "utf8")
      .split("\n")
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as { message: string });
  } catch {
    return [];
  }
}

/** Row counts of the pedagogical tables, for the S-131 audit that config never writes them. */
function pedagogicalCounts(path: string): Record<string, number> {
  if (!existsSync(path)) return {};
  const tables = ["exercises", "attempts", "slots", "violations", "schedule"];
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const names = new Set(
      (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(
        (row) => row.name,
      ),
    );
    const counts: Record<string, number> = {};
    for (const table of tables) {
      if (!names.has(table)) continue;
      const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
      counts[table] = Number(row.n);
    }
    return counts;
  } finally {
    db.close();
  }
}

/** One concrete URL per route template; the parameters are the fixture's own. */
function concretize(pattern: string): string {
  switch (pattern) {
    case "/api/source/:sourceId/page/:page.png":
      return `/api/source/${SOURCE_ID}/page/1.png`;
    case "/api/source/:sourceId/cover.png":
      return `/api/source/${SOURCE_ID}/cover.png`;
    case "/api/figure/:assetId":
      return `/api/figure/${ASSET_ID}`;
    case "/api/view/map":
      return "/api/view/map?course=crystallography-cubic-bragg";
    case "/api/view/:area":
      return "/api/view/disciplines";
    case "/*":
      return "/";
    default:
      return pattern;
  }
}

describe("S-116 — trilha W routes", () => {
  it("binds 127.0.0.1 only and refuses requests without the token", async () => {
    const fixture = makeFixture("bind");
    const running = await start(fixture);
    try {
      const address = running.server.address();
      assert.equal(typeof address, "object");
      assert.equal(address === null || typeof address === "string" ? address : address.address, "127.0.0.1");
      assert.match(running.token, /^[0-9a-f]{64}$/);
      assert.equal(running.url, `http://127.0.0.1:${running.port}/?t=${running.token}`);
      const origin = originOf(running);

      assert.equal((await jsonRequest(origin, "/")).status, 401);
      assert.equal((await jsonRequest(origin, "/?t=wrong")).status, 401);
      assert.equal((await jsonRequest(origin, "/api/events")).status, 401);

      const byHeader = await jsonRequest(origin, "/", { token: running.token });
      assert.equal(byHeader.status, 200);
      assert.equal(byHeader.headers["cache-control"], "no-store");

      const byQuery = await jsonRequest(origin, `/?t=${running.token}`);
      assert.equal(byQuery.status, 200);
    } finally {
      await running.close();
      fixture.cleanup();
    }
  });

  it("a refused request with a body larger than 1 MB is cut, not read to the end", async () => {
    const fixture = makeFixture("oversize-refusal");
    const running = await start(fixture);
    try {
      const totalBytes = 8 * 1024 * 1024;
      const chunk = Buffer.alloc(64 * 1024, 0x61);
      const outcome = await new Promise<{ status: number | null; sent: number }>((resolve, reject) => {
        let sent = 0;
        let settled = false;
        const settle = (value: { status: number | null; sent: number }): void => {
          if (settled) return;
          settled = true;
          resolve(value);
        };
        const request = httpRequest(new URL("/", originOf(running)), {
          method: "POST",
          headers: { "Content-Type": "application/octet-stream", "Content-Length": String(totalBytes) },
        });
        request.setTimeout(REQUEST_TIMEOUT_MS, () => request.destroy(new Error("request timed out")));
        request.on("response", (response: IncomingMessage) => {
          const status = response.statusCode ?? 0;
          response.resume();
          settle({ status, sent });
          request.destroy();
        });
        request.on("error", (error: NodeJS.ErrnoException) => {
          // Windows may cut the upload with a reset instead of delivering the
          // refusal; both are the server refusing to read the whole body.
          if (error.code === "ECONNRESET" || error.code === "EPIPE") settle({ status: null, sent });
          else if (!settled) reject(error);
        });
        const pump = (): void => {
          while (sent < totalBytes && !request.destroyed) {
            const size = Math.min(chunk.length, totalBytes - sent);
            sent += size;
            if (!request.write(chunk.subarray(0, size))) {
              request.once("drain", pump);
              return;
            }
          }
          if (!request.destroyed) request.end();
        };
        pump();
      });
      assert.ok(outcome.status === null || outcome.status === 401, "a reply is the refusal, never another status");
      assert.ok(
        outcome.sent < totalBytes,
        `the server must stop at 1 MB, but the client wrote all ${totalBytes} bytes`,
      );
    } finally {
      await running.close();
      fixture.cleanup();
    }
  });

  it("refuses a foreign Host header", async () => {
    const fixture = makeFixture("host");
    const running = await start(fixture);
    try {
      const origin = originOf(running);
      const foreign = await jsonRequest(origin, "/", {
        token: running.token,
        headers: { Host: "evil.example" },
      });
      assert.equal(foreign.status, 403);

      const withoutPort = await jsonRequest(origin, "/", {
        token: running.token,
        headers: { Host: "127.0.0.1" },
      });
      assert.equal(withoutPort.status, 403);

      const localhost = await jsonRequest(origin, "/", {
        token: running.token,
        headers: { Host: `localhost:${running.port}` },
      });
      assert.equal(localhost.status, 200);
    } finally {
      await running.close();
      fixture.cleanup();
    }
  });

  it("POST /api/input reaches Pi and Pi's events arrive on /api/events", async () => {
    const fixture = makeFixture("input");
    const running = await start(fixture);
    const stream = await openEvents(originOf(running), running.token);
    try {
      const accepted = await jsonRequest(originOf(running), "/api/input", {
        method: "POST",
        token: running.token,
        body: { text: "olá tutor /study bragg" },
      });
      assert.equal(accepted.status, 202);
      assert.equal(accepted.body["ok"], true);
      assert.equal(accepted.body["disposition"], "started");

      const frame = await stream.waitFor("pi");
      const payload = JSON.parse(frame.data) as {
        type?: unknown;
        command?: { type?: unknown; message?: unknown; id?: unknown };
      };
      assert.equal(payload.type, "fake_prompt");
      assert.equal(payload.command?.type, "prompt");
      assert.equal(payload.command?.message, "olá tutor /study bragg");
      assert.equal(typeof payload.command?.id, "string");
      assert.deepEqual(promptLog(fixture.paths), [{ message: "olá tutor /study bragg" }]);
    } finally {
      stream.close();
      await running.close();
      fixture.cleanup();
    }
  });

  it("when Pi exits the stream reports pi_exit and input answers 503", async () => {
    const fixture = makeFixture("exit");
    const running = await start(fixture);
    const stream = await openEvents(originOf(running), running.token);
    try {
      await jsonRequest(originOf(running), "/api/input", {
        method: "POST",
        token: running.token,
        body: { text: "die" },
      });

      const exit = await stream.waitFor("pi_exit");
      assert.equal(exit.event, "pi_exit");

      const afterExit = await jsonRequest(originOf(running), "/api/input", {
        method: "POST",
        token: running.token,
        body: { text: "still there?" },
      });
      assert.equal(afterExit.status, 503);
    } finally {
      stream.close();
      await running.close();
      fixture.cleanup();
    }
  });

  it("there is no route that changes state: every non-GET route other than /api/input answers 405", async () => {
    const fixture = makeFixture("methods");
    const running = await start(fixture, { naps2: false });
    try {
      const origin = originOf(running);

      const view = await jsonRequest(origin, "/api/view/disciplines", { token: running.token });
      assert.equal(view.status, 200, "GET is the only method the views answer");
      assert.equal(view.body["area"], "disciplines");
      const unknown = await jsonRequest(origin, "/api/view/no-such-area", { token: running.token });
      assert.equal(unknown.status, 404);

      // `/api/scan` predates this S-112 proof and is audited by 20.7: without
      // LEARNING_OS_NAPS2 it is absent, so it is not a state-changing route.
      const routes = [
        "/",
        "/index.html",
        "/app.js",
        "/app.css",
        "/missing.png",
        "/api/input",
        "/api/events",
        "/api/widget",
        "/api/view/disciplines",
        "/api/view/library",
        "/api/view/progress",
        "/api/view/reviews",
        "/api/view/no-such-area",
      ];
      for (const path of routes) {
        for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
          if (method === "POST" && path === "/api/input") continue;
          // S-193 — a body still in flight must be drained before the 405; on
          // Windows the unread body makes the client see a reset instead.
          // (`http.request` does not pair a body with DELETE, so only the
          // methods that carry one exercise the drain.)
          const response = await jsonRequest(origin, path, {
            method,
            token: running.token,
            ...(method === "DELETE" ? {} : { body: { probe: "the server drains this before refusing" } }),
          });
          assert.equal(response.status, 405, `${method} ${path} must not change state`);
          assert.deepEqual(response.body, { error: "method not allowed" }, `${method} ${path} answers the refusal`);
        }
      }
      for (const path of routes) {
        const response = await jsonRequest(origin, path, { method: "HEAD", token: running.token });
        assert.equal(response.status, 405, `HEAD ${path} must not change state`);
      }

      const accepted = await jsonRequest(origin, "/api/input", {
        method: "POST",
        token: running.token,
        body: { text: "/next" },
      });
      assert.equal(accepted.status, 202);
      assert.equal(accepted.body["ok"], true);
      assert.deepEqual(promptLog(fixture.paths), [{ message: "/next" }]);

      // S-131 adds exactly one documented exception: `config` routes under
      // /api/config/. They require the token, so without it they answer 401 and
      // never reach the 405 fallback above.
      const configRoutes = WEB_ROUTES.filter((route) => route.access === "config");
      assert.deepEqual(configRoutes.map((route) => `${route.method} ${route.pattern}`).sort(), [
        "DELETE /api/config/key",
        "GET /api/config/features",
        "GET /api/config/models",
        "POST /api/config/features",
        "POST /api/config/key",
        "POST /api/config/model",
      ]);
      for (const route of configRoutes) {
        const refused = await jsonRequest(origin, concretize(route.pattern), {
          method: route.method,
          // S-193 — the body is drained before the 401, never left unread.
          // `http.request` does not pair a body with GET or DELETE.
          ...(route.method === "GET" || route.method === "DELETE"
            ? {}
            : { body: { probe: "drained before the refusal" } }),
        });
        assert.equal(refused.status, 401, `${route.method} ${route.pattern} requires the token`);
      }
    } finally {
      await running.close();
      fixture.cleanup();
    }
  });

  it("every registered route is a closure-obeying GET or goes through Pi", async () => {
    // The table is the audit surface: every row is either read-only, one of the
    // two actions that reach Pi, or — since S-131 — a `config` route under
    // /api/config/ that edits only Pi's configuration and the settings table.
    const seen = new Set<string>();
    for (const route of WEB_ROUTES) {
      const key = `${route.method} ${route.pattern}`;
      assert.ok(!seen.has(key), `${key} is registered once`);
      seen.add(key);
      if (route.access === "config") {
        assert.ok(route.pattern.startsWith("/api/config/"), `${key} is the documented config exception`);
        assert.equal(route.closure, "none", `${key} carries no source material`);
        continue;
      }
      if (route.method === "GET") {
        assert.equal(route.access, "read", `${key} is read-only`);
        assert.notEqual(route.closure, undefined);
      } else {
        assert.equal(route.access, "pi", `${key} reaches Pi`);
        assert.ok(
          route.pattern === "/api/input" ||
            route.pattern === "/api/session/new" ||
            route.pattern === "/api/abort" ||
            route.pattern === "/api/scan" ||
            route.pattern === "/api/concurso/edital" ||
            route.pattern === "/api/upload" ||
            route.pattern === "/api/ui-response",
          `${key} is one of the actions the harness accepts`,
        );
        assert.equal(route.closure, "none", `${key} carries no source material`);
      }
    }
    assert.equal(
      WEB_ROUTES.filter((route) => route.method === "POST" && route.access !== "config")
        .map((route) => route.pattern)
        .sort()
        .join(","),
      "/api/abort,/api/concurso/edital,/api/input,/api/scan,/api/session/new,/api/ui-response,/api/upload",
      "the only actions outside the config exception are the edital upload and the Pi actions",
    );
    assert.deepEqual(
      WEB_ROUTES.filter((route) => route.access === "config" && route.method !== "GET")
        .map((route) => `${route.method} ${route.pattern}`)
        .sort(),
      ["DELETE /api/config/key", "POST /api/config/features", "POST /api/config/key", "POST /api/config/model"],
      "the config exception is exactly the routes S-131 names",
    );
    assert.deepEqual(
      WEB_ROUTES.filter((route) => route.closure === "gated")
        .map((route) => route.pattern)
        .sort(),
      ["/api/figure/:assetId", "/api/source/:sourceId/page/:page.png"],
      "the source bytes are the only closure-gated GETs",
    );

    const fixture = makeFixture("audit");
    writeHarnessState(fixture.paths, "visible");
    const running = await start(fixture, { naps2: true });
    try {
      const origin = originOf(running);

      // S-131's config exception still requires the session token.
      for (const route of WEB_ROUTES.filter((candidate) => candidate.access === "config")) {
        const refused = await jsonRequest(origin, concretize(route.pattern), {
          method: route.method,
          // S-193 — a body still in flight is drained before the 401.
          ...(route.method === "GET" || route.method === "DELETE"
            ? {}
            : { body: { probe: "drained before the refusal" } }),
        });
        assert.equal(refused.status, 401, `${route.method} ${route.pattern} requires the token`);
      }

      // Opening the feature list creates the learner settings tables; from then
      // on the config routes may change settings, never pedagogical rows.
      await jsonRequest(origin, "/api/config/features", { token: running.token });
      const pedagogicalBefore = pedagogicalCounts(fixture.paths.learnerDb);

      // Every GET row answers from its own handler, never from the 405 fallback.
      for (const route of WEB_ROUTES.filter((candidate) => candidate.method === "GET")) {
        const path = concretize(route.pattern);
        if (route.pattern === "/api/events") {
          const stream = await openEvents(origin, running.token);
          stream.close();
          continue;
        }
        const response = await jsonRequest(origin, path, { token: running.token });
        assert.equal(response.status, 200, `GET ${path} answers (${route.pattern})`);
      }

      const toggle = await jsonRequest(origin, "/api/config/features", {
        method: "POST",
        token: running.token,
        body: { key: "feature.routing", enabled: true },
      });
      assert.equal(toggle.status, 200);
      assert.deepEqual(
        pedagogicalCounts(fixture.paths.learnerDb),
        pedagogicalBefore,
        "the config routes never write a pedagogical table",
      );

      const input = await jsonRequest(origin, "/api/input", {
        method: "POST",
        token: running.token,
        body: { text: "/study ponder-bragg-2theta" },
      });
      assert.equal(input.status, 202);

      // While the harness hides the source the viewer answers 403 and the
      // Biblioteca view lists ids and counts only.
      writeHarnessState(fixture.paths, "hidden", "ClosedAttempt");
      for (const route of WEB_ROUTES.filter((candidate) => candidate.closure === "gated")) {
        const response = await jsonRequest(origin, concretize(route.pattern), { token: running.token });
        assert.equal(response.status, 403, `${route.pattern} is refused while hidden`);
      }
      const closed = await jsonRequest(origin, "/api/view/library", { token: running.token });
      assert.equal(closed.status, 200);
      assert.equal(closed.body["closed"], true);
      assert.ok(!closed.text.includes(SECRET), "the closed view carries no synthesis text");

      // POST /api/scan, the one other action, reaches Pi with the scanned file.
      const scan = await jsonRequest(origin, "/api/scan", {
        method: "POST",
        token: running.token,
        body: {},
      });
      assert.equal(scan.status, 202);
      const scanPrompt = promptLog(fixture.paths).find((entry) => entry.message.startsWith("/scan "));
      assert.ok(scanPrompt, "the scan enters Pi through the ordinary prompt path");
      assert.ok(/^\/scan .+scan-\d+\.png$/.test(scanPrompt.message));

      // Methods the table does not list are refused; no extra write route exists.
      const registered = new Set(WEB_ROUTES.map((route) => `${route.method} ${route.pattern}`));
      for (const route of WEB_ROUTES) {
        for (const method of ["PUT", "PATCH", "DELETE"]) {
          if (registered.has(`${method} ${route.pattern}`)) continue;
          const response = await jsonRequest(origin, concretize(route.pattern), {
            method,
            token: running.token,
            ...(method === "DELETE" ? {} : { body: { probe: "the server drains this before refusing" } }),
          });
          assert.equal(response.status, 405, `${method} ${route.pattern} is not a route`);
        }
      }
      assert.equal((await jsonRequest(origin, "/api/no-such-route", { token: running.token })).status, 404);
      assert.equal(
        (await jsonRequest(origin, "/api/no-such-route", { method: "POST", token: running.token, body: {} })).status,
        405,
      );

      // Visible again: the same source routes answer 200 and the view carries the text.
      writeHarnessState(fixture.paths, "visible");
      for (const route of WEB_ROUTES.filter((candidate) => candidate.closure === "gated")) {
        const response = await jsonRequest(origin, concretize(route.pattern), { token: running.token });
        assert.equal(response.status, 200, `${route.pattern} answers while visible`);
      }
      const visible = await jsonRequest(origin, "/api/view/library", { token: running.token });
      assert.equal(visible.body["closed"], false);
      assert.ok(visible.text.includes(SECRET), "the visible view carries the synthesis text");
    } finally {
      await running.close();
      fixture.cleanup();
    }
  });
});
