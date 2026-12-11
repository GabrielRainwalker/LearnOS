/**
 * S-202 — `npm run web` publishes a live instance and can be stopped from the
 * page. The file is the launcher's only way in: it holds the port and the
 * session token, is readable by the current user only, and disappears on a
 * clean exit. `POST /api/shutdown` runs "Exportar ao sair" (S-165) first.
 *
 * Pi is a tiny fake executable that drains stdin, selected through `piBin`.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { request as httpRequest, type IncomingHttpHeaders, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, it } from "node:test";

import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { ensureProfile, profilePaths } from "../../src/state/profiles.ts";
import { saveSyncSettings } from "../../web/config.ts";
import {
  instanceAlive,
  type RunningWebServer,
  readWebInstance,
  startWebServer,
  type WebInstance,
  webInstancePath,
} from "../../web/server.ts";

const FAKE_PI = `#!/usr/bin/env node
// Fake Pi for tests/web/instance-file.test.ts: this suite never prompts.
process.stdin.resume();
process.stdin.on("data", () => {});
process.stdin.on("end", () => process.exit(0));
`;

interface JsonResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: Record<string, unknown>;
}

const REQUEST_TIMEOUT_MS = 10_000;

let tempDir = "";
let fakePi = "";

before(() => {
  tempDir = mkdtempSync(join(tmpdir(), "learning-os-instance-"));
  fakePi = join(tempDir, "fake-pi.mjs");
  writeFileSync(fakePi, FAKE_PI, "utf8");
});

after(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

function makeDataDir(name: string): { dataDir: string; workspace: string } {
  const dataDir = join(tempDir, `${name}-data`);
  const workspace = join(tempDir, `${name}-workspace`);
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(workspace, { recursive: true });
  return { dataDir, workspace };
}

function start(dataDir: string, workspace: string, profileDir?: string): Promise<RunningWebServer> {
  return startWebServer({
    port: 0,
    workspace,
    dataDir,
    ...(profileDir === undefined ? {} : { profileDir }),
    piBin: fakePi,
  });
}

function jsonRequest(
  origin: string,
  path: string,
  options: { method?: string; token?: string } = {},
): Promise<JsonResponse> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    if (options.token !== undefined) headers["X-Learning-OS-Token"] = options.token;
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
          resolve({ status: response.statusCode ?? 0, headers: response.headers, body });
        });
      },
    );
    request.setTimeout(REQUEST_TIMEOUT_MS, () => request.destroy(new Error("request timed out")));
    request.on("error", reject);
    request.end();
  });
}

async function waitFor(check: () => boolean, message: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail(message);
}

/** A pid the operating system has already released. */
async function exitedPid(): Promise<number> {
  const child = spawn(process.execPath, ["-e", "process.exit(0)"], { stdio: "ignore" });
  const pid = child.pid;
  await new Promise<void>((resolve) => child.once("exit", () => resolve()));
  assert.ok(pid !== undefined);
  return pid;
}

describe("S-202 — the web instance file and shutdown", () => {
  it("the server writes the instance file with port, token and pid and removes it on exit", async () => {
    const { dataDir, workspace } = makeDataDir("writes");
    const running = await start(dataDir, workspace);
    try {
      const path = webInstancePath(dataDir);
      assert.ok(existsSync(path), "the server publishes its instance when it starts");

      const instance = readWebInstance(dataDir);
      assert.ok(instance !== null, "the file parses as an instance");
      assert.equal(instance.port, running.port);
      assert.equal(instance.token, running.token);
      assert.equal(instance.pid, process.pid);
      assert.ok(Number.isFinite(Date.parse(instance.startedAt)), "startedAt is an ISO timestamp");
      assert.ok(instanceAlive(instance), "the live server's pid is alive");

      if (process.platform !== "win32") {
        assert.equal(statSync(path).mode & 0o777, 0o600, "only the current user may read the token");
      }
    } finally {
      await running.close();
    }
    assert.equal(existsSync(webInstancePath(dataDir)), false, "a clean exit removes the instance file");
  });

  it("a stale instance file is replaced", async () => {
    const { dataDir, workspace } = makeDataDir("stale");
    const stale: WebInstance = {
      port: 9,
      token: "stale".repeat(8),
      pid: await exitedPid(),
      startedAt: "2020-01-01T00:00:00.000Z",
    };
    writeFileSync(webInstancePath(dataDir), `${JSON.stringify(stale)}\n`, "utf8");
    assert.equal(instanceAlive(stale), false, "the dead pid marks the file stale");

    const running = await start(dataDir, workspace);
    try {
      const current = readWebInstance(dataDir);
      assert.ok(current !== null);
      assert.notEqual(current.token, stale.token, "the stale token is never reused");
      assert.equal(current.port, running.port);
      assert.equal(current.pid, process.pid);
      assert.ok(instanceAlive(current));
    } finally {
      await running.close();
    }
  });

  it("shutdown needs the token and runs export-on-exit first", async () => {
    const { dataDir, workspace } = makeDataDir("shutdown");
    const folder = join(tempDir, "sync-folder");
    mkdirSync(folder, { recursive: true });

    const paths = profilePaths(dataDir, "default");
    ensureProfile(paths);
    new SqliteLearnerStore(paths.learnerDb).close();
    new SqliteEvidenceStore(paths.evidenceDb).close();
    const db = new DatabaseSync(paths.learnerDb);
    try {
      saveSyncSettings(db, { folder, autoExport: true });
    } finally {
      db.close();
    }

    const running = await start(dataDir, workspace, paths.dir);
    try {
      const origin = `http://127.0.0.1:${running.port}`;

      const refused = await jsonRequest(origin, "/api/shutdown", { method: "POST" });
      assert.equal(refused.status, 401, "shutdown without the token is refused");
      assert.ok(existsSync(webInstancePath(dataDir)), "a refused shutdown leaves the instance running");

      const accepted = await jsonRequest(origin, "/api/shutdown", { method: "POST", token: running.token });
      assert.equal(accepted.status, 200);
      assert.equal(accepted.body["ok"], true);
      assert.equal(accepted.body["exported"], true, "Exportar ao sair ran before the server stopped");

      const manifest = join(folder, "learning-os-sync", "default", "manifest.json");
      assert.ok(existsSync(manifest), "the bundle is on disk before the reply");

      await waitFor(
        () => !existsSync(webInstancePath(dataDir)),
        "the instance file is removed once the server shuts down",
      );
    } finally {
      await running.close();
    }
  });
});
