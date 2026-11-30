/**
 * S-131 — the `config` route class: token-gated, loopback-only, classified as
 * `config`, and never echoing an API key. Pi is a fake RPC executable that
 * records `set_model`; auth.json, settings.json and models.json live in a
 * temporary agent directory.
 */
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { get as httpGet, request as httpRequest, type IncomingHttpHeaders, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import { ensureProfile, profilePaths, setActiveProfile } from "../../src/state/profiles.ts";
import type { CatalogModel, CatalogProvider } from "../../web/config.ts";
import { type RunningWebServer, startWebServer, WEB_ROUTES } from "../../web/server.ts";

/** The fake key written under `"key"`; the value is readable, never random-looking. */
const SENTINELA_FICTICIA = "valor-falso-de-teste-4417";

function fakePiScript(logPath: string): string {
  return `#!/usr/bin/env node
// Fake Pi 1.5.2 RPC endpoint for tests/web/config-routes.test.ts.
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

function model(provider, id, name) {
  return { provider, id, name, reasoning: true, input: ["text", "image"] };
}

function write(record) {
  process.stdout.write(JSON.stringify(record) + "\\n");
}

function respond(command, data) {
  write({ id: command.id, type: "response", command: command.type, success: true, data });
}

function handle(line) {
  const command = JSON.parse(line);
  if (command.type === "get_available_models") {
    respond(command, {
      models: [
        model("moonshot", "kimi-k3", "Kimi K3"),
        model("openrouter", "kimi-k3", "Kimi K3 via OpenRouter"),
      ],
    });
    return;
  }
  if (command.type === "get_state") {
    respond(command, { model: model("moonshot", "kimi-k3", "Kimi K3") });
    return;
  }
  if (command.type === "set_model") {
    appendFileSync(${JSON.stringify(logPath)}, JSON.stringify(command) + "\\n");
    respond(command, model(command.provider, command.modelId, command.modelId));
    return;
  }
  if (command.type === "prompt") {
    respond(command, { disposition: "started" });
    return;
  }
}
`;
}

interface Fixture {
  root: string;
  agentDir: string;
  dataDir: string;
  workspace: string;
  learnerDb: string;
  fakePi: string;
  rpcLog: string;
  authPath: string;
  settingsPath: string;
  cleanup(): void;
}

interface JsonResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: Record<string, unknown>;
  text: string;
}

interface RawStream {
  frames: string[];
  close(): void;
}

const REQUEST_TIMEOUT_MS = 10_000;

let tempDir = "";
let counter = 0;

before(() => {
  tempDir = mkdtempSync(join(tmpdir(), "learnos-s131-config-"));
});

after(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

function makeFixture(): Fixture {
  counter += 1;
  const root = join(tempDir, `fixture-${counter}`);
  const agentDir = join(root, "agent");
  const dataDir = join(root, "data");
  const workspace = join(root, "workspace");
  const rpcLog = join(root, "rpc.log");
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(workspace, { recursive: true });
  const paths = profilePaths(dataDir, "default");
  ensureProfile(paths);
  setActiveProfile(dataDir, "default");

  const authPath = join(agentDir, "auth.json");
  const settingsPath = join(agentDir, "settings.json");
  writeFileSync(authPath, "{}\n", "utf8");
  writeFileSync(settingsPath, `${JSON.stringify({ theme: "dark" })}\n`, "utf8");
  writeFileSync(
    join(agentDir, "models.json"),
    `${JSON.stringify({
      providers: {
        moonshot: { name: "Moonshot AI", models: [{ id: "kimi-k3", name: "Kimi K3" }] },
        openrouter: { name: "OpenRouter", models: [{ id: "kimi-k3", name: "Kimi K3" }] },
      },
    })}\n`,
    "utf8",
  );

  const fakePi = join(root, "fake-pi.mjs");
  writeFileSync(fakePi, fakePiScript(rpcLog), "utf8");
  chmodSync(fakePi, 0o755);

  return {
    root,
    agentDir,
    dataDir,
    workspace,
    learnerDb: paths.learnerDb,
    fakePi,
    rpcLog,
    authPath,
    settingsPath,
    cleanup(): void {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function originOf(running: RunningWebServer): string {
  return `http://127.0.0.1:${running.port}`;
}

async function start(fixture: Fixture): Promise<RunningWebServer> {
  return startWebServer({
    port: 0,
    workspace: fixture.workspace,
    dataDir: fixture.dataDir,
    profileDir: profilePaths(fixture.dataDir, "default").dir,
    piBin: fixture.fakePi,
    env: { ...process.env, PI_CODING_AGENT_DIR: fixture.agentDir },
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
          resolve({ status: response.statusCode ?? 0, headers: response.headers, body, text });
        });
      },
    );
    request.setTimeout(REQUEST_TIMEOUT_MS, () => request.destroy(new Error("request timed out")));
    request.on("error", reject);
    request.end(payload);
  });
}

async function openRawStream(origin: string, token: string): Promise<RawStream> {
  const request = httpGet(new URL("/api/events", origin), { headers: { "X-Learning-OS-Token": token } });
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    request.once("response", resolve);
    request.once("error", reject);
  });
  assert.equal(response.statusCode, 200);
  const frames: string[] = [];
  response.setEncoding("utf8");
  response.on("data", (chunk: string) => frames.push(chunk));
  return {
    frames,
    close(): void {
      request.destroy();
      response.destroy();
    },
  };
}

function configRoutes(): (typeof WEB_ROUTES)[number][] {
  return WEB_ROUTES.filter((route) => route.access === "config");
}

describe("S-131 — config routes", () => {
  it("every config route requires the token and is classified as config", async () => {
    const fixture = makeFixture();
    const running = await start(fixture);
    try {
      const origin = originOf(running);
      const routes = configRoutes();
      assert.equal(routes.length, 6, "six config routes are registered");

      for (const route of routes) {
        assert.ok(route.pattern.startsWith("/api/config/"), `${route.pattern} lives under /api/config/`);
        assert.equal(route.closure, "none", `${route.method} ${route.pattern} carries no source material`);
        const refused = await jsonRequest(origin, route.pattern, {
          method: route.method,
          ...(route.method === "GET" ? {} : { body: {} }),
        });
        assert.equal(refused.status, 401, `${route.method} ${route.pattern} requires the token`);
      }

      const models = await jsonRequest(origin, "/api/config/models", { token: running.token });
      assert.equal(models.status, 200);
      assert.ok(Array.isArray(models.body["models"]));
      assert.ok(Array.isArray(models.body["providers"]));

      const features = await jsonRequest(origin, "/api/config/features", { token: running.token });
      assert.equal(features.status, 200);
      assert.ok(Array.isArray(features.body["features"]));
    } finally {
      await running.close();
      fixture.cleanup();
    }
  });

  it("saving a key writes auth.json atomically and the sentinel key appears in no response, event or log", async () => {
    const fixture = makeFixture();
    const running = await start(fixture);
    const stream = await openRawStream(originOf(running), running.token);
    const logged: string[] = [];
    const originalStderr = process.stderr.write;
    const originalStdout = process.stdout.write;
    process.stderr.write = ((chunk: unknown) => {
      logged.push(String(chunk));
      return true;
    }) as typeof process.stderr.write;
    process.stdout.write = ((chunk: unknown) => {
      logged.push(String(chunk));
      return true;
    }) as typeof process.stdout.write;
    try {
      const origin = originOf(running);
      const saved = await jsonRequest(origin, "/api/config/key", {
        method: "POST",
        token: running.token,
        body: { provider: "moonshot", key: SENTINELA_FICTICIA },
      });
      assert.equal(saved.status, 200);
      assert.equal(saved.body["ok"], true);
      assert.equal(saved.body["keyHint"], "…4417");
      assert.equal(saved.text.includes(SENTINELA_FICTICIA), false, "the response never echoes the key");

      const auth = JSON.parse(readFileSync(fixture.authPath, "utf8")) as Record<string, unknown>;
      assert.deepEqual(auth, {
        moonshot: { type: "api_key", key: SENTINELA_FICTICIA },
      });
      if (process.platform !== "win32") {
        assert.equal(statSync(fixture.authPath).mode & 0o777, 0o600, "auth.json is readable only by its owner");
      }
      const leftovers = readdirSync(fixture.agentDir).filter((name) => name.startsWith(".auth.json."));
      assert.deepEqual(leftovers, [], "the temporary file is renamed away");

      const models = await jsonRequest(origin, "/api/config/models", { token: running.token });
      assert.equal(models.status, 200);
      const providers = models.body["providers"] as CatalogProvider[];
      const moonshot = providers.find((provider) => provider.id === "moonshot");
      assert.equal(moonshot?.keyConfigured, true);
      assert.equal(moonshot?.keyHint, "…4417");
      assert.equal(models.text.includes(SENTINELA_FICTICIA), false, "the catalog never echoes the key");

      const removed = await jsonRequest(origin, "/api/config/key", {
        method: "DELETE",
        token: running.token,
        body: { provider: "moonshot" },
      });
      assert.equal(removed.status, 200, removed.text);
      assert.deepEqual(JSON.parse(readFileSync(fixture.authPath, "utf8")), {});
      assert.equal(removed.text.includes(SENTINELA_FICTICIA), false);
    } finally {
      process.stderr.write = originalStderr;
      process.stdout.write = originalStdout;
      stream.close();
      await running.close();
      fixture.cleanup();
    }

    assert.equal(logged.join("").includes(SENTINELA_FICTICIA), false, "no server log carries the key");
    assert.equal(stream.frames.join("").includes(SENTINELA_FICTICIA), false, "no SSE event carries the key");
  });

  it("choosing a model calls set_model and writes the default to Pi settings", async () => {
    const fixture = makeFixture();
    const running = await start(fixture);
    try {
      const origin = originOf(running);
      const chosen = await jsonRequest(origin, "/api/config/model", {
        method: "POST",
        token: running.token,
        body: { provider: "openrouter", modelId: "kimi-k3", makeDefault: true },
      });
      assert.equal(chosen.status, 200);
      assert.deepEqual(chosen.body, { ok: true });

      const commands = readFileSync(fixture.rpcLog, "utf8")
        .split("\n")
        .filter((line) => line.trim().length > 0)
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      const switchCommand = commands.find((command) => command["type"] === "set_model");
      assert.deepEqual(switchCommand, {
        id: switchCommand?.["id"],
        type: "set_model",
        provider: "openrouter",
        modelId: "kimi-k3",
      });

      const settings = JSON.parse(readFileSync(fixture.settingsPath, "utf8")) as Record<string, unknown>;
      assert.equal(settings["theme"], "dark", "other Pi settings survive the merge");
      assert.equal(settings["defaultProvider"], "openrouter");
      assert.equal(settings["defaultModel"], "kimi-k3");

      const models = await jsonRequest(origin, "/api/config/models", { token: running.token });
      assert.deepEqual(models.body["default"], { provider: "openrouter", id: "kimi-k3" });
      const listed = models.body["models"] as CatalogModel[];
      assert.ok(listed.some((model) => model.provider === "openrouter" && model.id === "kimi-k3"));
    } finally {
      await running.close();
      fixture.cleanup();
    }
  });

  it("an unknown feature key is refused", async () => {
    const fixture = makeFixture();
    const running = await start(fixture);
    try {
      const origin = originOf(running);
      const before = await jsonRequest(origin, "/api/config/features", { token: running.token });
      assert.equal(before.status, 200);
      const features = before.body["features"] as { key: string; label: string; enabled: boolean }[];
      assert.equal(features.length, 4);
      assert.ok(features.every((feature) => typeof feature.key === "string" && feature.label.length > 0));

      const refused = await jsonRequest(origin, "/api/config/features", {
        method: "POST",
        token: running.token,
        body: { key: "feature.not-known", enabled: true },
      });
      assert.equal(refused.status, 400);
      assert.match(String(refused.body["error"]), /unknown feature/);

      const known = await jsonRequest(origin, "/api/config/features", {
        method: "POST",
        token: running.token,
        body: { key: "feature.scanner", enabled: true },
      });
      assert.equal(known.status, 200);
      const toggled = await jsonRequest(origin, "/api/config/features", { token: running.token });
      const scanner = (toggled.body["features"] as { key: string; enabled: boolean }[]).find(
        (feature) => feature.key === "feature.scanner",
      );
      assert.equal(scanner?.enabled, true);
    } finally {
      await running.close();
      fixture.cleanup();
    }
  });
});
