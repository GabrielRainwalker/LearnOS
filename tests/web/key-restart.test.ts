/**
 * S-174 — a saved API key restarts the Pi RPC child so the new credential is
 * visible without closing `npm run web`.
 *
 * The fake Pi captures its authenticated catalog at startup, the way the real
 * one reads `auth.json`. A restart is therefore observable: the new child sees
 * the key and lists the provider's models; the old one keeps rejecting them.
 */
import assert from "node:assert/strict";
import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { get as httpGet, request as httpRequest, type IncomingHttpHeaders, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import { type Clock, Harness } from "../../src/core/controller.ts";
import type { ExerciseState, Target } from "../../src/core/types.ts";
import { crystallographyPack, expectedValues, readParameters } from "../../src/packs/crystallography/index.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { ensureProfile, profilePaths, setActiveProfile } from "../../src/state/profiles.ts";
import type { CatalogProvider } from "../../web/config.ts";
import { type RunningWebServer, startWebServer } from "../../web/server.ts";

/** The fake value written under `"key"`; readable, never random-looking (S-131). */
const SENTINELA_FICTICIA = "valor-falso-de-teste-4417";

const target: Target = {
  targetId: "ponder-bragg-2theta",
  statement: "Calcular d_hkl cúbico e θ/2θ pela Lei de Bragg para Cu (111), λ = 0,1542 nm",
  domainId: crystallographyPack.id,
  domainVersion: crystallographyPack.version,
  retention: "fluente",
  requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
  hiddenCues: [],
  publicParameters: { a_nm: 0.3615, hkl: [1, 1, 1], wavelength_nm: 0.1542, order: 1 },
};

let tick = 0;
const clock: Clock = {
  now: () => new Date(Date.UTC(2026, 11, 9, 12, 0, tick++)),
  id: () => `id-${tick++}`,
};

function answerFor(parameters: Readonly<Record<string, unknown>>): string {
  const expected = expectedValues(readParameters(parameters));
  return `d = ${expected.dhkl_nm.toFixed(4)} nm; theta = ${expected.theta_deg.toFixed(3)}; 2theta = ${expected.two_theta_deg.toFixed(3)}`;
}

const readTurn = () => ({
  phase: "Input" as const,
  actionKind: "read" as const,
  instruction: "Leia o bloco sobre a relação cúbica.",
  sourceVisibility: "visible" as const,
  hintLevel: "none" as const,
  diagnosis: null,
});

const attemptTurn = () => ({
  phase: "ClosedAttempt" as const,
  actionKind: "attempt" as const,
  instruction: "Apresente a conta com a fonte fechada.",
  sourceVisibility: "visible" as const,
  hintLevel: "none" as const,
  diagnosis: null,
});

const hintTurn = () => ({
  phase: "Intervene" as const,
  actionKind: "hint" as const,
  instruction: "Use a relação entre θ e o ângulo que o difratômetro reporta.",
  sourceVisibility: "hidden" as const,
  hintLevel: "H2" as const,
  diagnosis: "sem_execucao" as const,
});

interface FakePiOptions {
  /** S-206 — answer `get_available_models` only this long after startup. */
  catalogDelayMs?: number;
  /** S-252 — inject a setTimeout that fires early, like a coarse Windows timer. */
  timerFiresAfterMs?: number;
}

function fakePiScript(logPath: string, authPath: string, options: FakePiOptions = {}): string {
  const catalogDelayMs = options.catalogDelayMs ?? 0;
  const timerOverride =
    options.timerFiresAfterMs === undefined
      ? ""
      : `const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (callback, _delay, ...args) => realSetTimeout(callback, ${options.timerFiresAfterMs}, ...args);
`;
  return `#!/usr/bin/env node
// Fake Pi 1.5.2 RPC endpoint for tests/web/key-restart.test.ts.
import { appendFileSync, readFileSync } from "node:fs";
const logPath = ${JSON.stringify(logPath)};
const authPath = ${JSON.stringify(authPath)};
const catalogDelayMs = ${catalogDelayMs};
${timerOverride}let buffer = "";

function model(provider, id, name) {
  return { provider, id, name, reasoning: true, input: ["text", "image"] };
}

function authKeyPresent() {
  try {
    const auth = JSON.parse(readFileSync(authPath, "utf8"));
    return auth !== null && typeof auth === "object" && auth.moonshot !== undefined &&
      auth.moonshot.type === "api_key" && typeof auth.moonshot.key === "string" && auth.moonshot.key.length > 0;
  } catch {
    return false;
  }
}

// Pi resolves credentials when it starts; this is the property a restart fixes.
const availableAtStart = authKeyPresent();
// S-206 — the catalog loads asynchronously. Until it is ready the child answers
// "Model not found", exactly as the real one does while it reads auth.json.
// S-252 — the ready flag is set by the timer itself, never by recomputing
// Date.now(); a coarse timer can fire before the wall clock reaches the target.
let catalogReady = catalogDelayMs <= 0;
const waitingForCatalog = [];
function markCatalogReady() {
  if (catalogReady) return;
  catalogReady = true;
  for (const answer of waitingForCatalog.splice(0)) answer();
}
if (!catalogReady) setTimeout(markCatalogReady, catalogDelayMs);
let current = availableAtStart ? model("moonshot", "kimi-k3", "Kimi K3") : model("openrouter", "kimi-k3", "Kimi K3 via OpenRouter");
appendFileSync(logPath, JSON.stringify({ event: "start", moonshot: availableAtStart }) + "\\n");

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

function refuse(command, error) {
  write({ id: command.id, type: "response", command: command.type, success: false, error });
}

function handle(line) {
  const command = JSON.parse(line);
  appendFileSync(logPath, JSON.stringify({ event: "command", ...command }) + "\\n");
  if (command.type === "get_available_models") {
    const answer = () => {
      const models = availableAtStart && catalogReady
        ? [model("moonshot", "kimi-k3", "Kimi K3"), model("openrouter", "kimi-k3", "Kimi K3 via OpenRouter")]
        : [model("openrouter", "kimi-k3", "Kimi K3 via OpenRouter")];
      respond(command, { models });
    };
    if (catalogReady) answer();
    else waitingForCatalog.push(answer);
    return;
  }
  if (command.type === "get_state") {
    respond(command, { model: current });
    return;
  }
  if (command.type === "set_model") {
    if (!catalogReady || !availableAtStart || command.provider !== "moonshot" || command.modelId !== "kimi-k3") {
      refuse(command, "Model not found: " + command.provider + "/" + command.modelId);
      return;
    }
    current = model(command.provider, command.modelId, command.modelId);
    respond(command, current);
    return;
  }
  if (command.type === "prompt") {
    respond(command, { disposition: "started" });
    write({ type: "agent_settled" });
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
  body: Record<string, unknown>;
  text: string;
  headers: IncomingHttpHeaders;
}

interface RawStream {
  frames: string[];
  close(): void;
}

const REQUEST_TIMEOUT_MS = 10_000;

let tempDir = "";
let counter = 0;

before(() => {
  tempDir = mkdtempSync(join(tmpdir(), "learnos-s174-key-restart-"));
});

after(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

interface FixtureOptions {
  /** Pi's `settings.json`; the default is the theme-only file of S-174. */
  settings?: Record<string, unknown>;
  /** S-206 — how slow the fake child is to load its model catalog. */
  catalogDelayMs?: number;
  /** S-252 — inject an early-firing setTimeout into the fake child. */
  timerFiresAfterMs?: number;
}

function makeFixture(withExistingKey: boolean, options: FixtureOptions = {}): Fixture {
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
  writeFileSync(
    authPath,
    `${JSON.stringify(withExistingKey ? { moonshot: { type: "api_key", key: SENTINELA_FICTICIA } } : {})}\n`,
    "utf8",
  );
  writeFileSync(settingsPath, `${JSON.stringify(options.settings ?? { theme: "dark" })}\n`, "utf8");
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
  writeFileSync(
    fakePi,
    fakePiScript(rpcLog, authPath, {
      catalogDelayMs: options.catalogDelayMs ?? 0,
      ...(options.timerFiresAfterMs === undefined ? {} : { timerFiresAfterMs: options.timerFiresAfterMs }),
    }),
    "utf8",
  );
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

async function start(fixture: Fixture, modelReadyTimeoutMs?: number): Promise<RunningWebServer> {
  return startWebServer({
    port: 0,
    workspace: fixture.workspace,
    dataDir: fixture.dataDir,
    profileDir: profilePaths(fixture.dataDir, "default").dir,
    piBin: fixture.fakePi,
    env: { ...process.env, PI_CODING_AGENT_DIR: fixture.agentDir },
    ...(modelReadyTimeoutMs === undefined ? {} : { modelReadyTimeoutMs }),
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

function pause(ms = 20): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Waits for one SSE frame whose parsed `data` satisfies `accept`. */
async function waitForEvent(
  stream: RawStream,
  event: string,
  accept: (data: Record<string, unknown>) => boolean,
  timeoutMs = 5000,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const text = stream.frames.join("");
    let index = text.indexOf(`event: ${event}\n`);
    while (index !== -1) {
      const end = text.indexOf("\n\n", index);
      if (end !== -1) {
        const frame = text.slice(index, end);
        const dataLine = frame.split("\n").find((line) => line.startsWith("data: "));
        if (dataLine !== undefined) {
          const data = JSON.parse(dataLine.slice("data: ".length)) as Record<string, unknown>;
          if (accept(data)) return data;
        }
      }
      index = text.indexOf(`event: ${event}\n`, index + 1);
    }
    await pause();
  }
  throw new Error(`timed out waiting for SSE event '${event}'`);
}

interface LogRecord {
  event: string;
  type?: string;
  provider?: string;
  modelId?: string;
}

function logRecords(fixture: Fixture): LogRecord[] {
  try {
    return readFileSync(fixture.rpcLog, "utf8")
      .split("\n")
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as LogRecord);
  } catch {
    return [];
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await pause();
  }
  throw new Error("timed out waiting for the condition");
}

function starts(fixture: Fixture): LogRecord[] {
  return logRecords(fixture).filter((record) => record.event === "start");
}

/** S-252 — sends one RPC command to a fake Pi child and waits for its response. */
function askFakePi(
  child: ChildProcessWithoutNullStreams,
  command: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let buffer = "";
    const timer = setTimeout(() => {
      child.stdout.off("data", onData);
      reject(new Error(`timed out waiting for fake Pi response to ${String(command["type"])}`));
    }, REQUEST_TIMEOUT_MS);
    const onData = (chunk: Buffer): void => {
      buffer += chunk.toString("utf8");
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (line.trim().length > 0) {
          const record = JSON.parse(line) as Record<string, unknown>;
          if (record["id"] === command["id"]) {
            clearTimeout(timer);
            child.stdout.off("data", onData);
            resolve(record);
            return;
          }
        }
        newline = buffer.indexOf("\n");
      }
    };
    child.stdout.on("data", onData);
    child.stdin.write(`${JSON.stringify(command)}\n`);
  });
}

describe("S-174 — a saved key restarts Pi", () => {
  it("the fake catalog never answers before it is ready, whatever the timer resolution", async () => {
    // S-252 — a Windows timer can fire before Date.now() reaches the target.
    // The injected setTimeout fires 10 ms after startup for a 5 s delay; the
    // timer firing is what makes the fake ready, so the answer still includes
    // moonshot instead of the empty pre-catalog list.
    const fixture = makeFixture(true, { catalogDelayMs: 5_000, timerFiresAfterMs: 10 });
    const child = spawn(process.execPath, [fixture.fakePi], { stdio: ["pipe", "pipe", "pipe"] });
    try {
      const listed = await askFakePi(child, { id: "models-1", type: "get_available_models" });
      assert.equal(listed["success"], true);
      const data = listed["data"] as { models?: { provider?: string }[] };
      assert.ok(
        data.models?.some((entry) => entry.provider === "moonshot"),
        "the catalog is ready once the timer fires, independent of Date.now()",
      );

      const switched = await askFakePi(child, {
        id: "switch-1",
        type: "set_model",
        provider: "moonshot",
        modelId: "kimi-k3",
      });
      assert.equal(switched["success"], true, "the same ready flag accepts set_model");
    } finally {
      child.kill();
      fixture.cleanup();
    }
  });

  it("a refused set_model on <path> leaves the model pending with a notice instead of throwing", async () => {
    // S-252 — suspect 2: a refused `set_model` must never reach the test as a
    // thrown error. `<path>` is POST /api/config/model, the only route these
    // tests use to refuse a model directly. The refusal is answered with a 502
    // and the requested default stays pending; a restart that still cannot
    // authenticate the provider raises the pt-BR notice instead of rejecting.
    const fixture = makeFixture(false);
    const running = await start(fixture, 400);
    const stream = await openRawStream(originOf(running), running.token);
    try {
      const refused = await jsonRequest(originOf(running), "/api/config/model", {
        method: "POST",
        token: running.token,
        body: { provider: "moonshot", modelId: "kimi-k3", makeDefault: true },
      });
      assert.equal(refused.status, 502, refused.text);
      assert.equal(refused.body["error"], "Model not found: moonshot/kimi-k3");

      // The refusal is pending, never applied: the default is not written yet.
      let settings = JSON.parse(readFileSync(fixture.settingsPath, "utf8")) as Record<string, unknown>;
      assert.equal(settings["defaultModel"], undefined);

      // A restart that still cannot list the provider keeps the model pending
      // and raises the notice; the refused model is never an error.
      const saved = await jsonRequest(originOf(running), "/api/config/key", {
        method: "POST",
        token: running.token,
        body: { provider: "deepseek", key: SENTINELA_FICTICIA },
      });
      assert.equal(saved.status, 200, saved.text);

      const notice = await waitForEvent(
        stream,
        "model_notice",
        (data) => typeof data["message"] === "string" && data["message"].includes("moonshot/kimi-k3"),
      );
      assert.match(String(notice["message"]), /ainda não está disponível/);

      settings = JSON.parse(readFileSync(fixture.settingsPath, "utf8")) as Record<string, unknown>;
      assert.equal(settings["defaultModel"], undefined, "the refused default is never written");
    } finally {
      stream.close();
      await running.close();
      fixture.cleanup();
    }
  });

  it("saving a key restarts the Pi child and refreshes the model list", async () => {
    const fixture = makeFixture(false);
    const running = await start(fixture);
    const stream = await openRawStream(originOf(running), running.token);
    try {
      await waitFor(() => starts(fixture).length === 1);
      assert.equal(starts(fixture).length, 1, "one child before the key is saved");
      const before = await running.pi.getAvailableModels();
      assert.equal(
        before.some((entry) => (entry as { provider?: string }).provider === "moonshot"),
        false,
        "the first child does not know the provider yet",
      );

      const saved = await jsonRequest(originOf(running), "/api/config/key", {
        method: "POST",
        token: running.token,
        body: { provider: "moonshot", key: SENTINELA_FICTICIA },
      });
      assert.equal(saved.status, 200, saved.text);
      assert.equal(saved.body["keyHint"], "…4417");

      const event = await waitForEvent(stream, "models_changed", (data) => {
        const providers = Array.isArray(data["providers"]) ? (data["providers"] as CatalogProvider[]) : [];
        return providers.some((provider) => provider.id === "moonshot" && provider.keyConfigured === true);
      });
      const providers = event["providers"] as CatalogProvider[];
      assert.equal(providers.find((provider) => provider.id === "moonshot")?.keyConfigured, true);
      assert.ok(
        Array.isArray(event["models"]) &&
          (event["models"] as { provider: string; id: string }[]).some(
            (model) => model.provider === "moonshot" && model.id === "kimi-k3",
          ),
      );

      await waitFor(() => starts(fixture).length === 2);
      assert.equal(starts(fixture).length, 2, "the child was spawned again");
      const after = await running.pi.getAvailableModels();
      assert.ok(
        after.some(
          (entry) =>
            (entry as { provider?: string; id?: string }).provider === "moonshot" &&
            (entry as { id?: string }).id === "kimi-k3",
        ),
        "the new child lists the model of the saved key",
      );
      assert.equal(stream.frames.join("").includes("event: pi_exit"), false, "a restart is not an exit");
    } finally {
      stream.close();
      await running.close();
      fixture.cleanup();
    }
  });

  it("a pending default model is applied after the restart", async () => {
    // S-206 — the catalog takes 300 ms to load, the window where "Model not
    // found" used to drop the pending model.
    const fixture = makeFixture(false, { catalogDelayMs: 300 });
    const running = await start(fixture);
    try {
      const refused = await jsonRequest(originOf(running), "/api/config/model", {
        method: "POST",
        token: running.token,
        body: { provider: "moonshot", modelId: "kimi-k3", makeDefault: true },
      });
      assert.equal(refused.status, 502, "without the key the first child cannot switch");

      const saved = await jsonRequest(originOf(running), "/api/config/key", {
        method: "POST",
        token: running.token,
        body: { provider: "moonshot", key: SENTINELA_FICTICIA },
      });
      assert.equal(saved.status, 200, saved.text);
      await waitFor(() => starts(fixture).length === 2);
      assert.equal(starts(fixture).length, 2);

      const commands = logRecords(fixture);
      const secondStart = commands.findIndex(
        (record, index) =>
          record.event === "start" && commands.slice(0, index).some((entry) => entry.event === "start"),
      );
      assert.ok(secondStart !== -1, "the restart is in the log");
      const switches = commands.filter((record) => record.event === "command" && record.type === "set_model");
      assert.equal(switches.length, 2, "the failed attempt and the post-restart application");
      const lastSwitch = commands.lastIndexOf(switches[switches.length - 1] as LogRecord);
      assert.ok(lastSwitch > secondStart, "the pending model is applied by the restarted child");
      assert.deepEqual(
        { provider: switches[1]?.provider, modelId: switches[1]?.modelId },
        { provider: "moonshot", modelId: "kimi-k3" },
      );

      const settings = JSON.parse(readFileSync(fixture.settingsPath, "utf8")) as Record<string, unknown>;
      assert.equal(settings["theme"], "dark", "other Pi settings survive");
      assert.equal(settings["defaultProvider"], "moonshot");
      assert.equal(settings["defaultModel"], "kimi-k3");
    } finally {
      await running.close();
      fixture.cleanup();
    }
  });

  it("a model still unknown after the wait stays pending and raises a notice", async () => {
    const fixture = makeFixture(false);
    // The fake never lists moonshot; the wait is shortened so the test is fast.
    const running = await start(fixture, 400);
    const stream = await openRawStream(originOf(running), running.token);
    try {
      const refused = await jsonRequest(originOf(running), "/api/config/model", {
        method: "POST",
        token: running.token,
        body: { provider: "moonshot", modelId: "kimi-k3", makeDefault: true },
      });
      assert.equal(refused.status, 502, "without the key the first child cannot switch");

      // A restart for another provider: moonshot stays unknown to the child.
      const saved = await jsonRequest(originOf(running), "/api/config/key", {
        method: "POST",
        token: running.token,
        body: { provider: "deepseek", key: SENTINELA_FICTICIA },
      });
      assert.equal(saved.status, 200, saved.text);

      const notice = await waitForEvent(
        stream,
        "model_notice",
        (data) => typeof data["message"] === "string" && data["message"].includes("moonshot/kimi-k3"),
      );
      const message = String(notice["message"]);
      assert.match(message, /ainda não está disponível/, "the notice is in pt-BR");
      assert.match(message, /Configurações/, "the notice says where to check the key");

      const settings = JSON.parse(readFileSync(fixture.settingsPath, "utf8")) as Record<string, unknown>;
      assert.equal(settings["defaultModel"], undefined, "the unknown default is not written");

      // It really stayed pending: the restart that sees the key applies it.
      const applied = await jsonRequest(originOf(running), "/api/config/key", {
        method: "POST",
        token: running.token,
        body: { provider: "moonshot", key: SENTINELA_FICTICIA },
      });
      assert.equal(applied.status, 200, applied.text);
      const after = JSON.parse(readFileSync(fixture.settingsPath, "utf8")) as Record<string, unknown>;
      assert.equal(after["defaultProvider"], "moonshot");
      assert.equal(after["defaultModel"], "kimi-k3");
    } finally {
      stream.close();
      await running.close();
      fixture.cleanup();
    }
  });

  it("the header shows the model the child reports, not the requested one", async () => {
    const fixture = makeFixture(false);
    const running = await start(fixture, 400);
    const stream = await openRawStream(originOf(running), running.token);
    try {
      const refused = await jsonRequest(originOf(running), "/api/config/model", {
        method: "POST",
        token: running.token,
        body: { provider: "moonshot", modelId: "kimi-k3", makeDefault: true },
      });
      assert.equal(refused.status, 502);

      const saved = await jsonRequest(originOf(running), "/api/config/key", {
        method: "POST",
        token: running.token,
        body: { provider: "deepseek", key: SENTINELA_FICTICIA },
      });
      assert.equal(saved.status, 200, saved.text);

      // `current` is what `get_state` reports, and the header reads it; the
      // requested moonshot/kimi-k3 is never used as a fallback.
      const event = await waitForEvent(
        stream,
        "models_changed",
        (data) => data["current"] !== null && typeof data["current"] === "object",
      );
      assert.deepEqual(event["current"], { provider: "openrouter", id: "kimi-k3" });

      const catalog = await jsonRequest(originOf(running), "/api/config/models", { token: running.token });
      assert.equal(catalog.status, 200, catalog.text);
      assert.deepEqual(catalog.body["current"], { provider: "openrouter", id: "kimi-k3" });
    } finally {
      stream.close();
      await running.close();
      fixture.cleanup();
    }
  });

  it("on start, a settings default that is not the current model raises the notice", async () => {
    // The launcher (S-202) starts Pi with this default; without the key the
    // child reports its own model instead.
    const fixture = makeFixture(false, {
      settings: { theme: "dark", defaultProvider: "moonshot", defaultModel: "kimi-k3" },
    });
    const running = await start(fixture);
    const stream = await openRawStream(originOf(running), running.token);
    try {
      const notice = await waitForEvent(
        stream,
        "model_notice",
        (data) => typeof data["message"] === "string" && data["message"].includes("moonshot/kimi-k3"),
      );
      const message = String(notice["message"]);
      assert.match(message, /ainda não está disponível/);
      assert.match(message, /Configurações/);

      const state = await running.pi.getState();
      const current = state?.["model"] as { provider?: string; id?: string } | undefined;
      assert.equal(current?.provider, "openrouter", "the child reports its own model");
    } finally {
      stream.close();
      await running.close();
      fixture.cleanup();
    }
  });

  it("removing a key also restarts", async () => {
    const fixture = makeFixture(true);
    const running = await start(fixture);
    const stream = await openRawStream(originOf(running), running.token);
    try {
      const before = await running.pi.getAvailableModels();
      assert.ok(
        before.some((entry) => (entry as { provider?: string }).provider === "moonshot"),
        "the first child starts with the key",
      );

      const removed = await jsonRequest(originOf(running), "/api/config/key", {
        method: "DELETE",
        token: running.token,
        body: { provider: "moonshot" },
      });
      assert.equal(removed.status, 200, removed.text);
      await waitFor(() => starts(fixture).length === 2);
      assert.equal(starts(fixture).length, 2, "removal restarts the child too");

      const event = await waitForEvent(stream, "models_changed", (data) => {
        const providers = Array.isArray(data["providers"]) ? (data["providers"] as CatalogProvider[]) : [];
        return providers.some((provider) => provider.id === "moonshot" && provider.keyConfigured === false);
      });
      const providers = event["providers"] as CatalogProvider[];
      assert.equal(providers.find((provider) => provider.id === "moonshot")?.keyConfigured, false);

      const after = await running.pi.getAvailableModels();
      assert.equal(
        after.some((entry) => (entry as { provider?: string }).provider === "moonshot"),
        false,
        "the restarted child no longer authenticates the provider",
      );
    } finally {
      stream.close();
      await running.close();
      fixture.cleanup();
    }
  });

  it("pedagogical state survives the restart", async () => {
    const fixture = makeFixture(false);
    const running = await start(fixture);
    let before: ExerciseState;
    const first = new SqliteLearnerStore(fixture.learnerDb);
    try {
      const harness = Harness.begin(crystallographyPack, first, "s-key-restart", target, clock);
      assert.equal(harness.acceptTurn(readTurn()).status, "accepted");
      assert.equal(harness.acceptTurn(attemptTurn()).status, "accepted");
      const outcome = harness.submitAttempt(answerFor(harness.snapshot().currentItem.publicParameters));
      assert.equal(outcome.verification.ok, true);
      assert.equal(outcome.slotFilled, "closed_production");
      assert.equal(harness.acceptTurn(hintTurn()).status, "accepted");
      before = harness.snapshot();
      assert.equal(before.phase, "Intervene");
      assert.equal(before.hintLevel, "H2");

      const saved = await jsonRequest(originOf(running), "/api/config/key", {
        method: "POST",
        token: running.token,
        body: { provider: "moonshot", key: SENTINELA_FICTICIA },
      });
      assert.equal(saved.status, 200, saved.text);
      await waitFor(() => starts(fixture).length === 2);
      assert.equal(starts(fixture).length, 2);
    } finally {
      first.close();
    }

    // A new store over the same file stands for the process a restart leaves.
    const second = new SqliteLearnerStore(fixture.learnerDb);
    try {
      const listed = second.listExercises(1);
      assert.equal(listed.length, 1);
      assert.equal(listed[0]?.sessionId, "s-key-restart");
      const latest = listed[0];
      assert.ok(latest);
      const resumed = Harness.resume(crystallographyPack, second, latest.sessionId, clock);
      assert.deepEqual(resumed.snapshot(), before);
    } finally {
      second.close();
      await running.close();
      fixture.cleanup();
    }
  });
});
