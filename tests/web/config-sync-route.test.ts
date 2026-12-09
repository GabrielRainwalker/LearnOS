/**
 * S-179 — `config.sync` is a real route.
 *
 * The view builder existed in `web/views/config.ts`, but it was missing from
 * `CONFIG_VIEWS` and from the dispatcher, so `GET /api/view/config.sync`
 * answered 404. This test boots the local server with a fake Pi and asks the
 * route through HTTP, as the page does.
 */
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { get as httpGet, type IncomingHttpHeaders, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { ensureProfile, profilePaths, setActiveProfile } from "../../src/state/profiles.ts";
import { type RunningWebServer, startWebServer } from "../../web/server.ts";

const FAKE_PI = `#!/usr/bin/env node
// Fake Pi RPC endpoint for tests/web/config-sync-route.test.ts.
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

function respond(command, data) {
  process.stdout.write(JSON.stringify({ id: command.id, type: "response", command: command.type, success: true, data }) + "\\n");
}

function handle(line) {
  const command = JSON.parse(line);
  if (command.type === "get_available_models") {
    respond(command, { models: [] });
    return;
  }
  if (command.type === "get_state") {
    respond(command, {});
    return;
  }
  respond(command, {});
}
`;

interface JsonResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: Record<string, unknown>;
  text: string;
}

function get(origin: string, path: string, token?: string): Promise<JsonResponse> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    if (token !== undefined) headers["X-Learning-OS-Token"] = token;
    const request = httpGet(new URL(path, origin), { headers }, (response: IncomingMessage) => {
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
    });
    request.setTimeout(10_000, () => request.destroy(new Error("request timed out")));
    request.on("error", reject);
  });
}

interface Fixture {
  root: string;
  dataDir: string;
  profileDir: string;
  agentDir: string;
  workspace: string;
  fakePi: string;
  cleanup(): void;
}

let counter = 0;

function makeFixture(): Fixture {
  counter += 1;
  const root = mkdtempSync(join(tmpdir(), `learning-os-sync-route-${counter}-`));
  const agentDir = join(root, "agent");
  const dataDir = join(root, "data");
  const workspace = join(root, "workspace");
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(workspace, { recursive: true });

  const paths = profilePaths(dataDir, "default");
  ensureProfile(paths);
  setActiveProfile(dataDir, "default");

  const fakePi = join(root, "fake-pi.mjs");
  writeFileSync(fakePi, FAKE_PI, "utf8");
  chmodSync(fakePi, 0o755);

  return {
    root,
    dataDir,
    profileDir: paths.dir,
    agentDir,
    workspace,
    fakePi,
    cleanup(): void {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

async function start(fixture: Fixture): Promise<RunningWebServer> {
  return startWebServer({
    port: 0,
    workspace: fixture.workspace,
    dataDir: fixture.dataDir,
    profileDir: fixture.profileDir,
    piBin: fixture.fakePi,
    env: { ...process.env, PI_CODING_AGENT_DIR: fixture.agentDir },
  });
}

describe("S-179 — config.sync route", () => {
  it("GET /api/view/config.sync answers 200", async () => {
    const fixture = makeFixture();
    const running = await start(fixture);
    try {
      const origin = `http://127.0.0.1:${running.port}`;
      assert.equal((await get(origin, "/api/view/config.sync")).status, 401, "the token is still required");

      const response = await get(origin, "/api/view/config.sync", running.token);
      assert.equal(response.status, 200, response.text);
      assert.equal(response.body["area"], "config.sync");
      assert.equal(typeof response.body["statusText"], "string");
      assert.ok(Array.isArray(response.body["actions"]));
    } finally {
      await running.close();
      fixture.cleanup();
    }
  });
});
