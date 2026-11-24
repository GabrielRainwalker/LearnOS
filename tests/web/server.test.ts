/**
 * S-110 — local web server: loopback-only binding, session token, Host guard,
 * and the RPC bridge. Pi is a small fake executable that speaks the installed
 * Pi 1.5.2 RPC protocol (JSONL commands on stdin, responses/events on stdout),
 * selected through LEARNING_OS_PI_BIN. No model and no network are involved.
 */
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { get as httpGet, request as httpRequest, type IncomingHttpHeaders, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import { type RunningWebServer, startWebServer } from "../../web/server.ts";

const FAKE_PI = `#!/usr/bin/env node
// Fake Pi 1.5.2 RPC endpoint for tests/web/server.test.ts.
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

function write(record, then) {
  process.stdout.write(JSON.stringify(record) + "\\n", then);
}

function handle(line) {
  const command = JSON.parse(line);
  if (command.type !== "prompt") return;
  if (command.message === "die") {
    write({ id: command.id, type: "response", command: "prompt", success: true, data: { disposition: "started" } }, () =>
      process.exit(0),
    );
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
    write({ id: command.id, type: "response", command: "prompt", success: true, data: { disposition: "started" } });
    return;
  }
  write({ type: "fake_prompt", command });
  write({ id: command.id, type: "response", command: "prompt", success: true, data: { disposition: "started" } });
}
`;

interface SseFrame {
  event: string;
  data: string;
}

interface EventStream {
  waitFor(event: string, timeoutMs?: number): Promise<SseFrame>;
  close(): void;
}

interface JsonResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: Record<string, unknown>;
  text: string;
}

interface Waiter {
  event: string;
  resolve(frame: SseFrame): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout;
}

const REQUEST_TIMEOUT_MS = 5_000;
const EVENT_TIMEOUT_MS = 5_000;

let tempDir = "";
let workspace = "";
let fakePi = "";

before(() => {
  tempDir = mkdtempSync(join(tmpdir(), "learning-os-web-"));
  workspace = join(tempDir, "workspace");
  mkdirSync(workspace, { recursive: true });
  fakePi = join(tempDir, "fake-pi.mjs");
  writeFileSync(fakePi, FAKE_PI, "utf8");
  chmodSync(fakePi, 0o755);
  process.env["LEARNING_OS_PI_BIN"] = fakePi;
});

after(() => {
  delete process.env["LEARNING_OS_PI_BIN"];
  rmSync(tempDir, { recursive: true, force: true });
});

function originOf(running: RunningWebServer): string {
  return `http://127.0.0.1:${running.port}`;
}

async function start(): Promise<RunningWebServer> {
  return startWebServer({ port: 0, workspace });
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

describe("S-110 — local web server", () => {
  it("binds 127.0.0.1 only and refuses requests without the token", async () => {
    const running = await start();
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
    }
  });

  it("refuses a foreign Host header", async () => {
    const running = await start();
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
    }
  });

  it("POST /api/input reaches Pi and Pi's events arrive on /api/events", async () => {
    const running = await start();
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
    } finally {
      stream.close();
      await running.close();
    }
  });

  it("/api/widget returns the last widget lines Pi reported", async () => {
    const running = await start();
    const stream = await openEvents(originOf(running), running.token);
    try {
      const accepted = await jsonRequest(originOf(running), "/api/input", {
        method: "POST",
        token: running.token,
        body: { text: "widget" },
      });
      assert.equal(accepted.status, 202);

      // Pi wrote both extension-UI records before the prompt response. Waiting
      // for both `pi` frames proves the server has already seen them.
      await stream.waitFor("pi");
      await stream.waitFor("pi");

      const snapshot = await jsonRequest(originOf(running), "/api/widget", { token: running.token });
      assert.equal(snapshot.status, 200);
      assert.deepEqual(snapshot.body["widget"], ["NOW   Bragg", "GAP   —", "orçamento: US$ 0,00 / US$ 0,50 sessão"]);
      assert.equal(snapshot.body["status"], "fase=explain · fonte=hidden · hint=none · slots=0/3");
    } finally {
      stream.close();
      await running.close();
    }
  });

  it("when Pi exits the stream reports pi_exit and input answers 503", async () => {
    const running = await start();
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
    }
  });
});
