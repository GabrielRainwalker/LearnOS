/**
 * S-215 — a broken models.json is shown, not silently ignored.
 *
 * Pi skips the whole file when `JSON.parse` fails, so the check has to keep the
 * raw text: only then can it turn V8's character position into a line and a
 * column. The check never reads an `apiKey` value; it only keeps the `$NAME`
 * the file declares.
 *
 * The last test starts the real web server with a fake Pi, because "no key
 * value appears in any response" is a property of the route, not of the pure
 * helper alone.
 */
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import { ensureProfile, profilePaths, setActiveProfile } from "../../src/state/profiles.ts";
import { checkModelsJson } from "../../web/config.ts";
import { startWebServer } from "../../web/server.ts";

/** A fake value, readable on purpose and never random-looking (S-131, S-215). */
const SENTINELA_FICTICIA = "valor-falso-de-teste-4417";

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  title: string;
  hidden: boolean;
  type: string;
  children: FakeNode[];
  listeners: Map<string, (event?: unknown) => unknown>;
  append(...nodes: FakeNode[]): void;
  addEventListener(type: string, listener: (event?: unknown) => unknown): void;
}

interface FakeDocument {
  createElement(tag: string): FakeNode;
}

interface ConfigModule {
  renderModelsJsonCard(
    check: unknown,
    documentRef: FakeDocument,
    handlers?: { copyPath?: (path: string) => unknown },
  ): FakeNode | null;
}

const APP_URL = new URL("../../web/public/areas/config.js", import.meta.url).href;

let cached: Promise<ConfigModule> | null = null;

function loadConfig(): Promise<ConfigModule> {
  if (cached === null) cached = import(APP_URL) as Promise<ConfigModule>;
  return cached;
}

function fakeNode(tag: string): FakeNode {
  return {
    tag,
    className: "",
    textContent: "",
    title: "",
    hidden: false,
    type: "",
    children: [],
    listeners: new Map(),
    append(...nodes: FakeNode[]): void {
      this.children.push(...nodes);
    },
    addEventListener(type: string, listener: (event?: unknown) => unknown): void {
      this.listeners.set(type, listener);
    },
  };
}

function fakeDocument(): FakeDocument {
  return {
    createElement(tag: string): FakeNode {
      return fakeNode(tag);
    },
  };
}

function textOf(node: FakeNode): string {
  return [node.textContent, ...node.children.map(textOf)].filter((part) => part.length > 0).join("\n");
}

function hasClass(node: FakeNode, className: string): boolean {
  return node.className.split(/\s+/u).includes(className);
}

function findClass(root: FakeNode, className: string): FakeNode[] {
  const found: FakeNode[] = [];
  for (const child of root.children) {
    if (hasClass(child, className)) found.push(child);
    found.push(...findClass(child, className));
  }
  return found;
}

function fakePiScript(): string {
  return `#!/usr/bin/env node
// Minimal fake Pi 1.5.2 RPC endpoint for tests/web/models-json-check.test.ts.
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
  return { provider, id, name, reasoning: true, input: ["text"] };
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
    respond(command, { models: [model("moonshot", "kimi-k3", "Kimi K3")] });
    return;
  }
  if (command.type === "get_state") {
    respond(command, { model: model("moonshot", "kimi-k3", "Kimi K3") });
    return;
  }
  if (command.type === "prompt") {
    respond(command, { disposition: "started" });
  }
}
`;
}

interface JsonResponse {
  status: number;
  body: Record<string, unknown>;
  text: string;
}

function jsonRequest(origin: string, path: string, token: string): Promise<JsonResponse> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      new URL(path, origin),
      { method: "GET", headers: { "X-Learning-OS-Token": token } },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          const body = text.length > 0 ? (JSON.parse(text) as Record<string, unknown>) : {};
          resolve({ status: response.statusCode ?? 0, body, text });
        });
      },
    );
    request.setTimeout(10_000, () => request.destroy(new Error("request timed out")));
    request.on("error", reject);
    request.end();
  });
}

let tempDir = "";

before(() => {
  tempDir = mkdtempSync(join(tmpdir(), "learnos-s215-models-"));
});

after(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

describe("S-215 — models.json is checked, not ignored", () => {
  it("a models.json with a missing comma is reported with its line and column", async () => {
    const config = await loadConfig();
    const text = `{
  "providers": {
    "moonshot": { "name": "Moonshot AI" }
    "openrouter": { "name": "OpenRouter" }
  }
}
`;

    const check = checkModelsJson(text, "/tmp/agent/models.json", null);

    assert.equal(check.issues.length, 1);
    const issue = check.issues[0];
    assert.ok(issue !== undefined);
    assert.equal(issue.kind, "invalid_json");
    assert.equal(issue.line, 4, "the missing comma is detected on the fourth line");
    assert.equal(issue.column, 5, "the column is computed from the character position");
    assert.equal(issue.provider, null);
    assert.equal(issue.env, null, "a parse error never names a provider");
    assert.match(issue.text, /linha 4, coluna 5/u);
    assert.match(issue.text, /Pi ignora o arquivo inteiro \(modelos e preços\)/u);

    const card = config.renderModelsJsonCard(check, fakeDocument());
    assert.ok(card !== null, "the invalid file produces a card");
    assert.ok(hasClass(card, "models-json-card"));
    assert.match(textOf(card), /linha 4, coluna 5/u);
    assert.ok(
      findClass(card, "models-json-copy").length === 1 || textOf(card).includes("copiar caminho"),
      "the card offers the path to copy",
    );
  });

  it("a provider in models.json absent from the catalog is reported with its env var name", async () => {
    const config = await loadConfig();
    const text = `${JSON.stringify(
      {
        providers: {
          acme: {
            name: "Acme",
            apiKey: "$ACME_API_KEY",
            models: [{ id: "acme-1", name: "Acme One" }],
          },
        },
      },
      null,
      2,
    )}\n`;

    const check = checkModelsJson(text, "/tmp/agent/models.json", ["moonshot"]);

    assert.equal(check.issues.length, 1);
    const issue = check.issues[0];
    assert.ok(issue !== undefined);
    assert.equal(issue.kind, "missing_provider");
    assert.equal(issue.provider, "acme");
    assert.equal(issue.env, "ACME_API_KEY", "the $NAME from apiKey is the only key-shaped value kept");
    assert.equal(issue.line, null);
    assert.equal(issue.column, null);
    assert.match(issue.text, /o provedor acme está no models.json mas o Pi não o listou/u);
    assert.match(issue.text, /confira a chave \(ACME_API_KEY\) em Chaves de API/u);

    const card = config.renderModelsJsonCard(check, fakeDocument());
    assert.ok(card !== null, "the missing provider produces a card");
    assert.match(textOf(card), /ACME_API_KEY/u);
  });

  it("no key value from models.json appears in any response", async () => {
    const root = join(tempDir, "no-key-leak");
    const agentDir = join(root, "agent");
    const dataDir = join(root, "data");
    const workspace = join(root, "workspace");
    const modelsPath = join(agentDir, "models.json");
    mkdirSync(agentDir, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    ensureProfile(profilePaths(dataDir, "default"));
    setActiveProfile(dataDir, "default");
    writeFileSync(
      modelsPath,
      `${JSON.stringify(
        {
          providers: {
            acme: {
              name: "Acme",
              apiKey: SENTINELA_FICTICIA,
              models: [{ id: "acme-1", name: "Acme One" }],
            },
          },
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    const fakePi = join(root, "fake-pi.mjs");
    writeFileSync(fakePi, fakePiScript(), "utf8");
    chmodSync(fakePi, 0o755);

    const running = await startWebServer({
      port: 0,
      workspace,
      dataDir,
      profileDir: profilePaths(dataDir, "default").dir,
      piBin: fakePi,
      env: { ...process.env, PI_CODING_AGENT_DIR: agentDir },
    });
    try {
      const origin = `http://127.0.0.1:${running.port}`;
      const models = await jsonRequest(origin, "/api/config/models", running.token);
      assert.equal(models.status, 200);
      assert.equal(
        models.text.includes(SENTINELA_FICTICIA),
        false,
        "the literal apiKey value never reaches the response",
      );

      const check = models.body["modelsJson"] as { path?: unknown; issues?: unknown } | undefined;
      assert.equal(check?.path, modelsPath, "the response carries the path the card copies");
      assert.ok(Array.isArray(check?.issues), "the response carries the check itself");
      const issue = (check.issues as Array<Record<string, unknown>>).find(
        (candidate) => candidate["provider"] === "acme",
      );
      assert.ok(issue !== undefined, "the provider missing from get_available_models is reported");
      assert.equal(issue["env"], null, "a literal apiKey yields no env var name to show");
    } finally {
      await running.close();
    }
  });

  it("a valid file shows no card", async () => {
    const config = await loadConfig();
    const text = `${JSON.stringify(
      {
        providers: {
          moonshot: {
            name: "Moonshot AI",
            apiKey: "$MOONSHOT_API_KEY",
            models: [{ id: "kimi-k3", name: "Kimi K3" }],
          },
        },
      },
      null,
      2,
    )}\n`;

    const check = checkModelsJson(text, "/tmp/agent/models.json", ["moonshot"]);

    assert.deepEqual(check.issues, [], "a parsed file whose provider Pi lists has no issue");
    assert.equal(config.renderModelsJsonCard(check, fakeDocument()), null, "the page shows no card");
  });
});
