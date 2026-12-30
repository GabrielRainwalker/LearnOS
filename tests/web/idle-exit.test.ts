/**
 * S-271 — the server exits when the last browser page closes.
 *
 * Open pages are the `/api/events` SSE connections. An injected `exitProcess`
 * records the exit code without ending the test process; the instance file and
 * the fake Pi process prove the idle shutdown runs the same close path as
 * `/api/shutdown`.
 */
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { get as httpGet, request as httpRequest, type IncomingHttpHeaders, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

import { ensureProfile, profilePaths } from "../../src/state/profiles.ts";
import { type RunningWebServer, startWebServer, WEB_INSTANCE_FILE } from "../../web/server.ts";

const KEEP_RUNNING_FEATURE = "feature.keepRunningOnClose";

const FAKE_PI = `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
const marker = process.env["LEARNING_OS_TEST_PI_PID_FILE"];
if (typeof marker === "string" && marker.length > 0) appendFileSync(marker, process.pid + "\\n");
process.stdin.setEncoding("utf8");
process.stdin.on("data", () => {});
process.stdin.on("end", () => process.exit(0));
`;

interface Fixture {
  root: string;
  dataDir: string;
  workspace: string;
  profileDir: string;
  fakePi: string;
  pidFile: string;
  cleanup(): void;
}

interface JsonResponse {
  status: number;
  body: Record<string, unknown>;
  text: string;
  headers: IncomingHttpHeaders;
}

interface PageStream {
  close(): void;
}

let tempDir = "";
let counter = 0;

after(() => {
  if (tempDir.length > 0) rmSync(tempDir, { recursive: true, force: true });
});

function makeFixture(): Fixture {
  if (tempDir.length === 0) tempDir = mkdtempSync(join(tmpdir(), "learnos-s271-idle-"));
  counter += 1;
  const root = join(tempDir, `fixture-${counter}`);
  const dataDir = join(root, "data");
  const workspace = join(root, "workspace");
  const pidFile = join(root, "pi.pid");
  mkdirSync(workspace, { recursive: true });
  const paths = profilePaths(dataDir, "default");
  ensureProfile(paths);
  const fakePi = join(root, "fake-pi.mjs");
  writeFileSync(fakePi, FAKE_PI, "utf8");
  chmodSync(fakePi, 0o755);
  return {
    root,
    dataDir,
    workspace,
    profileDir: paths.dir,
    fakePi,
    pidFile,
    cleanup(): void {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await pause(10);
  }
  throw new Error("timed out waiting for the condition");
}

function originOf(running: RunningWebServer): string {
  return `http://127.0.0.1:${running.port}`;
}

async function start(fixture: Fixture, idleMs: number, exits: number[]): Promise<RunningWebServer> {
  return startWebServer({
    port: 0,
    workspace: fixture.workspace,
    dataDir: fixture.dataDir,
    profileDir: fixture.profileDir,
    piBin: fixture.fakePi,
    env: {
      ...process.env,
      LEARNING_OS_IDLE_EXIT_MS: String(idleMs),
      LEARNING_OS_TEST_PI_PID_FILE: fixture.pidFile,
    },
    exitProcess: (code) => {
      exits.push(code);
    },
  });
}

function jsonRequest(
  origin: string,
  path: string,
  options: { method?: string; token?: string; body?: unknown } = {},
): Promise<JsonResponse> {
  const payload = options.body === undefined ? undefined : JSON.stringify(options.body);
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    if (options.token !== undefined) headers["X-Learning-OS-Token"] = options.token;
    if (payload !== undefined) {
      headers["Content-Type"] = "application/json";
      headers["Content-Length"] = String(Buffer.byteLength(payload));
    }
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
          resolve({ status: response.statusCode ?? 0, body, text, headers: response.headers });
        });
      },
    );
    request.setTimeout(5_000, () => request.destroy(new Error("request timed out")));
    request.on("error", reject);
    request.end(payload);
  });
}

/** Opens one page stream and waits for the first SSE event, so the server counted it. */
async function openPage(running: RunningWebServer): Promise<PageStream> {
  const request = httpGet(new URL("/api/events", originOf(running)), {
    headers: { "X-Learning-OS-Token": running.token },
  });
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    request.once("response", resolve);
    request.once("error", reject);
  });
  assert.equal(response.statusCode, 200, "SSE must accept the token");
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timed out waiting for the first SSE frame")), 3_000);
    response.once("data", () => {
      clearTimeout(timer);
      resolve();
    });
    response.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
  response.resume();
  return {
    close(): void {
      request.destroy();
      response.destroy();
    },
  };
}

function readPiPid(fixture: Fixture): number {
  const lines = readFileSync(fixture.pidFile, "utf8")
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const pid = Number(lines.at(-1));
  assert.ok(Number.isInteger(pid) && pid > 0, "fake Pi wrote its pid");
  return pid;
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

describe("S-271 — idle exit when the last browser page closes", () => {
  it("the server does not start the idle timer before the first page connects", async () => {
    const fixture = makeFixture();
    const exits: number[] = [];
    const running = await start(fixture, 50, exits);
    try {
      await pause(250);
      assert.deepEqual(exits, [], "no idle timer before the first page connected");
      const version = await jsonRequest(originOf(running), "/api/version", { token: running.token });
      assert.equal(version.status, 200, "the server is still serving");
    } finally {
      await running.close();
      fixture.cleanup();
    }
  });

  it("when the last page disconnects, the server shuts down after the grace period with code 0", async () => {
    const fixture = makeFixture();
    const exits: number[] = [];
    const running = await start(fixture, 120, exits);
    try {
      const page = await openPage(running);
      page.close();
      await waitFor(() => exits.length > 0, 15_000);
      assert.deepEqual(exits, [0]);
    } finally {
      await running.close();
      fixture.cleanup();
    }
  });

  it("a page that reconnects within the grace period keeps the server running", async () => {
    const fixture = makeFixture();
    const exits: number[] = [];
    const running = await start(fixture, 250, exits);
    try {
      const first = await openPage(running);
      first.close();
      await pause(60);
      const second = await openPage(running);
      await pause(350);
      assert.deepEqual(exits, [], "the reconnect cancelled the grace timer");
      second.close();
    } finally {
      await running.close();
      fixture.cleanup();
    }
  });

  it("two pages: closing one keeps the server running", async () => {
    const fixture = makeFixture();
    const exits: number[] = [];
    const running = await start(fixture, 120, exits);
    try {
      const first = await openPage(running);
      const second = await openPage(running);
      first.close();
      await pause(300);
      assert.deepEqual(exits, [], "one page is still open");
      second.close();
    } finally {
      await running.close();
      fixture.cleanup();
    }
  });

  it("the idle shutdown stops Pi and removes the instance file", async () => {
    const fixture = makeFixture();
    const exits: number[] = [];
    const running = await start(fixture, 80, exits);
    try {
      await waitFor(() => existsSync(fixture.pidFile));
      const pid = readPiPid(fixture);
      assert.equal(pidAlive(pid), true, "fake Pi is running");
      assert.equal(existsSync(join(fixture.dataDir, WEB_INSTANCE_FILE)), true, "instance file exists");

      const page = await openPage(running);
      page.close();
      await waitFor(() => exits.length > 0, 15_000);

      assert.deepEqual(exits, [0]);
      assert.equal(existsSync(join(fixture.dataDir, WEB_INSTANCE_FILE)), false, "instance file removed");
      assert.equal(pidAlive(pid), false, "Pi was stopped before exiting");
    } finally {
      await running.close();
      fixture.cleanup();
    }
  });

  it("with Continuar rodando on, closing the last page does not stop the server", async () => {
    const fixture = makeFixture();
    const exits: number[] = [];
    const running = await start(fixture, 80, exits);
    try {
      const enabled = await jsonRequest(originOf(running), "/api/config/features", {
        method: "POST",
        token: running.token,
        body: { key: KEEP_RUNNING_FEATURE, enabled: true },
      });
      assert.equal(enabled.status, 200, enabled.text);
      assert.equal(enabled.body["ok"], true);

      const page = await openPage(running);
      page.close();
      await pause(300);
      assert.deepEqual(exits, [], "the idle exit is opted out");
      const version = await jsonRequest(originOf(running), "/api/version", { token: running.token });
      assert.equal(version.status, 200, "the server still answers");
    } finally {
      await running.close();
      fixture.cleanup();
    }
  });
});
