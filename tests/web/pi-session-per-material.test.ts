/**
 * S-232 — one Pi conversation per material.
 *
 * The fake Pi records every RPC command. Opening a material binds the Pi
 * conversation to it on the server; switching materials waits for the agent to
 * settle and asks Pi for `new_session` before the study command. A cancelled
 * `new_session` (a `session_before_switch` handler returned `cancelled: true`)
 * keeps the current material and shows the pt-BR notice.
 */
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { type RunningWebServer, startWebServer, WEB_ROUTES } from "../../web/server.ts";

const MATERIAL_URL = new URL("../../web/public/shell/material.js", import.meta.url).href;
const SWITCH_NOTICE = "termine ou encerre a tentativa antes de trocar de material";

interface FakePiOptions {
  logPath: string;
  cancelPath: string;
}

function fakePiScript(options: FakePiOptions): string {
  return `#!/usr/bin/env node
// Fake Pi 1.5.2 RPC endpoint for tests/web/pi-session-per-material.test.ts.
import { appendFileSync, existsSync } from "node:fs";
const logPath = ${JSON.stringify(options.logPath)};
const cancelPath = ${JSON.stringify(options.cancelPath)};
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

function respond(command, data) {
  write({ id: command.id, type: "response", command: command.type, success: true, data });
}

function handle(line) {
  const command = JSON.parse(line);
  appendFileSync(
    logPath,
    JSON.stringify({ type: command.type, message: typeof command.message === "string" ? command.message : null }) + "\\n",
  );
  if (command.type === "get_state") {
    respond(command, { sessionId: "fake-session", sessionFile: null });
    return;
  }
  if (command.type === "get_available_models") {
    respond(command, { models: [] });
    return;
  }
  if (command.type === "get_commands") {
    respond(command, { commands: [] });
    return;
  }
  if (command.type === "abort") {
    write({ id: command.id, type: "response", command: "abort", success: true });
    return;
  }
  if (command.type === "new_session") {
    respond(command, { cancelled: existsSync(cancelPath) });
    return;
  }
  if (command.type === "prompt") {
    respond(command, { disposition: "started" });
    setTimeout(() => write({ type: "agent_settled" }), 25);
  }
}
`;
}

interface CommandRecord {
  type: string;
  message: string | null;
}

interface JsonResponse {
  status: number;
  body: Record<string, unknown>;
}

interface RuntimeStub {
  token: string;
  studyMaterialId: string | null;
  materialStreams: Map<string, unknown>;
  materialIndex: unknown;
  routed: string | null;
  window: { location: { hash: string } };
  sessionCrumbLabel: { textContent: string };
  sessionCrumb: { hidden: boolean };
  backToConcursos: { hidden: boolean };
  materialHomeHost: { hidden: boolean };
  materialSideHost: { hidden: boolean; replaceChildren(): void };
  sent: string[];
  notices: { message: string; type: string }[];
  fetch(input: string | URL, init?: Record<string, unknown>): Promise<Response>;
  showConversation(): void;
  render(): void;
  send(text: string): Promise<void>;
  notifyLocally(message: string, type: string): void;
}

interface Fixture {
  server: RunningWebServer;
  tempDir: string;
  logPath: string;
  cancelPath: string;
  workspace: string;
  cleanup(): Promise<void>;
}

async function makeFixture(): Promise<Fixture> {
  const tempDir = mkdtempSync(join(tmpdir(), "learning-os-s232-"));
  const workspace = join(tempDir, "workspace");
  const profileDir = join(tempDir, "profile");
  mkdirSync(workspace, { recursive: true });
  mkdirSync(profileDir, { recursive: true });
  const logPath = join(tempDir, "pi-commands.log");
  const cancelPath = join(tempDir, "cancel-new-session");
  const fakePi = join(tempDir, "fake-pi.mjs");
  writeFileSync(fakePi, fakePiScript({ logPath, cancelPath }), "utf8");
  chmodSync(fakePi, 0o755);
  const server = await startWebServer({
    port: 0,
    workspace,
    dataDir: tempDir,
    profileDir,
    piBin: fakePi,
  });
  return {
    server,
    tempDir,
    logPath,
    cancelPath,
    workspace,
    async cleanup(): Promise<void> {
      await server.close();
      rmSync(tempDir, { recursive: true, force: true });
    },
  };
}

function readCommands(logPath: string): CommandRecord[] {
  if (!existsSync(logPath)) return [];
  return readFileSync(logPath, "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as CommandRecord);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForCommand(logPath: string, predicate: (command: CommandRecord) => boolean): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    if (readCommands(logPath).some(predicate)) return;
    await delay(10);
  }
  assert.fail("timed out waiting for fake Pi command");
}

function sourceOf(sourceId: string, title: string): Record<string, unknown> {
  return { sourceId, title, resumeSessionId: null };
}

function createRuntime(server: RunningWebServer, hash = "#/estudar"): RuntimeStub {
  const origin = `http://127.0.0.1:${server.port}`;
  const nativeFetch = globalThis.fetch;
  const location = { hash };
  const runtime: RuntimeStub = {
    token: server.token,
    studyMaterialId: null,
    materialStreams: new Map(),
    materialIndex: null,
    routed: null,
    window: { location },
    sessionCrumbLabel: { textContent: "" },
    sessionCrumb: { hidden: true },
    backToConcursos: { hidden: true },
    materialHomeHost: { hidden: true },
    materialSideHost: { hidden: true, replaceChildren: () => undefined },
    sent: [],
    notices: [],
    fetch: (input, init) => nativeFetch(new URL(typeof input === "string" ? input : input.href, origin), init),
    showConversation: () => undefined,
    render: () => undefined,
    async send(text: string): Promise<void> {
      runtime.sent.push(text);
      const response = await nativeFetch(new URL("/api/input", origin), {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Learning-OS-Token": server.token },
        body: JSON.stringify({ text }),
      });
      assert.ok(response.ok, "the study command reaches Pi");
    },
    notifyLocally(message: string, type: string): void {
      runtime.notices.push({ message, type });
    },
  };
  return runtime;
}

async function postSessionNew(server: RunningWebServer, body: unknown, token?: string): Promise<JsonResponse> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token !== undefined) headers["X-Learning-OS-Token"] = token;
  const response = await fetch(`http://127.0.0.1:${server.port}/api/session/new`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  const json = (await response.json()) as Record<string, unknown>;
  return { status: response.status, body: json };
}

describe("S-232 — one Pi conversation per material", () => {
  it("switching material calls new_session before sending the study command", async () => {
    const fixture = await makeFixture();
    try {
      const material = (await import(MATERIAL_URL)) as {
        createMaterialController(runtime: RuntimeStub): { openMaterial(source: unknown): Promise<void> };
      };
      const runtime = createRuntime(fixture.server);
      const controller = material.createMaterialController(runtime);

      await controller.openMaterial(sourceOf("livro-a", "Biologia Geral"));
      await waitForCommand(fixture.logPath, (command) => command.type === "prompt");
      await controller.openMaterial(sourceOf("livro-b", "Física Básica"));
      await waitForCommand(
        fixture.logPath,
        (command) => command.type === "prompt" && command.message === "/study livro-b",
      );

      const commands = readCommands(fixture.logPath);
      const prompts = commands.filter((command) => command.type === "prompt");
      assert.deepEqual(
        prompts.map((command) => command.message),
        ["/study livro-a", "/study livro-b"],
        "each material is opened with its own study command",
      );
      const switchAt = commands.findIndex((command) => command.type === "new_session");
      const studyBAt = commands.findIndex(
        (command) => command.type === "prompt" && command.message === "/study livro-b",
      );
      assert.notEqual(switchAt, -1, "switching material asks Pi for a fresh conversation");
      assert.ok(switchAt < studyBAt, "new_session happens before the study command");
      assert.equal(
        commands.some((command) => command.type === "abort"),
        false,
        "the bridge waits for Pi to settle; abort is not used",
      );
    } finally {
      await fixture.cleanup();
    }
  });

  it("staying in the same material does not start a new session", async () => {
    const fixture = await makeFixture();
    try {
      const material = (await import(MATERIAL_URL)) as {
        createMaterialController(runtime: RuntimeStub): { openMaterial(source: unknown): Promise<void> };
      };
      const runtime = createRuntime(fixture.server);
      const controller = material.createMaterialController(runtime);

      await controller.openMaterial(sourceOf("livro-a", "Biologia Geral"));
      await controller.openMaterial(sourceOf("livro-a", "Biologia Geral"));
      await waitForCommand(
        fixture.logPath,
        (command) => command.type === "prompt" && command.message === "/study livro-a",
      );
      await delay(50);
      assert.equal(readCommands(fixture.logPath).filter((command) => command.type === "prompt").length, 2);
      assert.equal(
        readCommands(fixture.logPath).some((command) => command.type === "new_session"),
        false,
        "opening the same material never calls new_session",
      );
      assert.equal(runtime.studyMaterialId, "livro-a");
      assert.equal(runtime.notices.length, 0);
    } finally {
      await fixture.cleanup();
    }
  });

  it("a cancelled new_session keeps the current material and shows the notice", async () => {
    const fixture = await makeFixture();
    try {
      const material = (await import(MATERIAL_URL)) as {
        createMaterialController(runtime: RuntimeStub): { openMaterial(source: unknown): Promise<void> };
      };
      const runtime = createRuntime(fixture.server);
      const controller = material.createMaterialController(runtime);

      await controller.openMaterial(sourceOf("livro-a", "Biologia Geral"));
      writeFileSync(fixture.cancelPath, "cancelled", "utf8");
      // The router already moved the hash to B before asking the controller.
      runtime.window.location.hash = "#/estudar/livro-b";
      await controller.openMaterial(sourceOf("livro-b", "Física Básica"));

      assert.equal(runtime.studyMaterialId, "livro-a", "the current material is kept");
      assert.equal(runtime.window.location.hash, "#/estudar/livro-a", "the page stays on the current material");
      assert.equal(runtime.sent.includes("/study livro-b"), false, "B's study command is never sent");
      assert.ok(
        runtime.notices.some((notice) => notice.message === SWITCH_NOTICE),
        "the cancelled switch shows the pt-BR notice",
      );
      const commands = readCommands(fixture.logPath);
      assert.equal(
        commands.filter((command) => command.type === "new_session").length,
        1,
        "Pi was asked once and refused",
      );
    } finally {
      await fixture.cleanup();
    }
  });

  it("the session route needs the token and is classified pi", async () => {
    const fixture = await makeFixture();
    try {
      const route = WEB_ROUTES.find((entry) => entry.pattern === "/api/session/new");
      assert.ok(route !== undefined, "the route is published in the route audit table");
      assert.equal(route.method, "POST");
      assert.equal(route.access, "pi");
      assert.equal(route.closure, "none");

      const withoutToken = await postSessionNew(fixture.server, { sourceId: "livro-a" });
      assert.equal(withoutToken.status, 401, "a request without the session token is refused");

      const withToken = await postSessionNew(fixture.server, { sourceId: "livro-a" }, fixture.server.token);
      assert.equal(withToken.status, 200);
      assert.equal(withToken.body["ok"], true);
      assert.equal(withToken.body["sourceId"], "livro-a");
      assert.equal(withToken.body["newSession"], false, "the first material adopts the empty Pi conversation");
    } finally {
      await fixture.cleanup();
    }
  });
});
