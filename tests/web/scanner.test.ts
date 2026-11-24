/**
 * S-115 — the scanner route: NAPS2 produces one PNG and `/scan <file>` carries
 * it into the same closed-attempt flow S-91/S-92 own.
 *
 * Pi and NAPS2 are small executables. Pi records every prompt it receives; the
 * fake NAPS2 records its argv and writes a real 1×1 PNG where `-o` points. No
 * model, no scanner and no network are involved.
 */
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { after, before, describe, it } from "node:test";

import { SCAN_TIMEOUT_MS, scanPage } from "../../web/scanner.ts";
import { type RunningWebServer, startWebServer, WEB_STATE_FILE } from "../../web/server.ts";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2ZQAAAABJRU5ErkJggg==",
  "base64",
);

const FAKE_PI = `#!/usr/bin/env node
// Fake Pi RPC endpoint: records each prompt and answers success.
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

function handle(line) {
  const command = JSON.parse(line);
  if (command.type !== "prompt") return;
  if (process.env.PI_LOG) {
    appendFileSync(process.env.PI_LOG, JSON.stringify({ message: command.message }) + "\\n");
  }
  process.stdout.write(
    JSON.stringify({
      id: command.id,
      type: "response",
      command: "prompt",
      success: true,
      data: { disposition: "started" },
    }) + "\\n",
  );
}
`;

const FAKE_NAPS2 = `#!/usr/bin/env node
// Fake NAPS2.Console.exe: records the argv it really received and writes the PNG.
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
const argv = process.argv.slice(2);
if (process.env.SCAN_LOG) appendFileSync(process.env.SCAN_LOG, JSON.stringify({ argv }) + "\\n");
const at = argv.indexOf("-o");
const output = at === -1 ? undefined : argv[at + 1];
if (output !== undefined) {
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, Buffer.from("${PNG.toString("base64")}", "base64"));
}
`;

const HANGING_NAPS2 = `#!/usr/bin/env node
// Fake NAPS2 that never answers, so the timeout is observable.
setInterval(() => {}, 1000);
`;

interface JsonResponse {
  status: number;
  body: Record<string, unknown>;
}

interface ScanInvocation {
  argv: string[];
}

interface PromptRecord {
  message: string;
}

let tempDir = "";
let fakePi = "";
let fakeNaps2 = "";
let hangingNaps2 = "";

before(() => {
  tempDir = mkdtempSync(join(tmpdir(), "learnos-s115-scan-"));
  fakePi = join(tempDir, "fake-pi.mjs");
  writeFileSync(fakePi, FAKE_PI, "utf8");
  chmodSync(fakePi, 0o755);

  // A path with spaces would break if `spawn` went through a shell.
  const scannerDir = join(tempDir, "naps 2");
  mkdirSync(scannerDir, { recursive: true });
  fakeNaps2 = join(scannerDir, "NAPS2 Console.mjs");
  writeFileSync(fakeNaps2, FAKE_NAPS2, "utf8");
  chmodSync(fakeNaps2, 0o755);

  hangingNaps2 = join(scannerDir, "hanging NAPS2 Console.mjs");
  writeFileSync(hangingNaps2, HANGING_NAPS2, "utf8");
  chmodSync(hangingNaps2, 0o755);
});

after(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

function workspaceFor(name: string): string {
  const directory = join(tempDir, `workspace-${name}`);
  mkdirSync(directory, { recursive: true });
  return directory;
}

function profileFor(name: string): string {
  const directory = join(tempDir, `profile-${name}`);
  mkdirSync(directory, { recursive: true });
  return directory;
}

function environment(profileDir: string, scanner: string | null = fakeNaps2): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LEARNING_OS_PI_BIN: fakePi,
    PI_LOG: join(profileDir, "pi.log"),
    SCAN_LOG: join(profileDir, "scan.log"),
  };
  if (scanner === null) delete env.LEARNING_OS_NAPS2;
  else env.LEARNING_OS_NAPS2 = scanner;
  return env;
}

function writeState(profileDir: string, phase: string, visibility: "visible" | "hidden"): void {
  writeFileSync(
    join(profileDir, WEB_STATE_FILE),
    JSON.stringify({
      phase,
      sourceVisibility: visibility,
      sessionId: "s115-session",
      targetId: "ponder-bragg-2theta",
      updatedAt: new Date().toISOString(),
    }),
    "utf8",
  );
}

function api(running: RunningWebServer, path: string, method = "GET"): Promise<JsonResponse> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      new URL(path, `http://127.0.0.1:${running.port}`),
      { method, headers: { "X-Learning-OS-Token": running.token } },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          const body = text.length > 0 ? (JSON.parse(text) as Record<string, unknown>) : {};
          resolve({ status: response.statusCode ?? 0, body });
        });
      },
    );
    request.setTimeout(10_000, () => request.destroy(new Error("request timed out")));
    request.on("error", reject);
    request.end();
  });
}

function readLines<T>(path: string): T[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as T);
}

describe("S-115 — scanner service", () => {
  it("with LEARNING_OS_NAPS2 unset the route is absent", async () => {
    const profileDir = profileFor("unset");
    const running = await startWebServer({
      port: 0,
      workspace: workspaceFor("unset"),
      profileDir,
      env: environment(profileDir, null),
    });
    try {
      assert.equal((await api(running, "/api/scan", "POST")).status, 404);
      assert.equal((await api(running, "/api/scan", "GET")).status, 404);
      assert.equal(existsSync(join(profileDir, "scan.log")), false, "the scanner must not run");
    } finally {
      await running.close();
    }
  });

  it("a scan outside a closed attempt is refused without running the scanner", async () => {
    const profileDir = profileFor("open");
    writeState(profileDir, "Target", "visible");
    const running = await startWebServer({
      port: 0,
      workspace: workspaceFor("open"),
      profileDir,
      env: environment(profileDir),
    });
    try {
      const refused = await api(running, "/api/scan", "POST");
      assert.equal(refused.status, 409);
      assert.equal(existsSync(join(profileDir, "scan.log")), false, "the scanner must not run");
      assert.deepEqual(readLines(join(profileDir, "pi.log")), []);
    } finally {
      await running.close();
    }
  });

  it("a scan sends /scan with the produced file to Pi", async () => {
    const profileDir = profileFor("closed");
    writeState(profileDir, "ClosedAttempt", "hidden");
    const running = await startWebServer({
      port: 0,
      workspace: workspaceFor("closed"),
      profileDir,
      env: environment(profileDir),
    });
    try {
      const accepted = await api(running, "/api/scan", "POST");
      assert.equal(accepted.status, 202);
      assert.equal(accepted.body.ok, true);

      const invocations = readLines<ScanInvocation>(join(profileDir, "scan.log"));
      assert.equal(invocations.length, 1);
      const produced = invocations[0]?.argv[1];
      if (typeof produced !== "string") assert.fail("the fake scanner did not receive an output path");
      assert.match(basename(produced), /^scan-\d+\.png$/);
      assert.ok(existsSync(produced), "NAPS2 wrote the page");

      const prompts = readLines<PromptRecord>(join(profileDir, "pi.log"));
      assert.equal(prompts.length, 1);
      assert.equal(prompts[0]?.message, `/scan ${produced}`);
    } finally {
      await running.close();
    }
  });

  it("the scanner is run with an argument array and a timeout, never through a shell", async () => {
    const dir = mkdtempSync(join(tmpdir(), "learnos-s115-args-"));
    const log = join(dir, "scan.log");
    const env: NodeJS.ProcessEnv = { ...process.env, LEARNING_OS_NAPS2: fakeNaps2, SCAN_LOG: log };
    try {
      const scanned = await scanPage(join(dir, "out"), { env, now: () => 1_234 });
      assert.ok(scanned.ok);
      assert.equal(scanned.file, join(dir, "out", "scan-1234.png"));
      assert.ok(existsSync(scanned.file));

      // The fake executable lives under a path with spaces: only an argument
      // array with `shell: false` reaches it, and `--force` stays its own arg.
      const invocations = readLines<ScanInvocation>(log);
      assert.deepEqual(
        invocations.map((entry) => entry.argv),
        [["-o", join(dir, "out", "scan-1234.png"), "--force"]],
      );

      assert.equal(SCAN_TIMEOUT_MS, 120_000);
      const timedOut = await scanPage(join(dir, "timeout"), {
        env: { ...env, LEARNING_OS_NAPS2: hangingNaps2 },
        timeoutMs: 200,
      });
      assert.equal(timedOut.ok, false);
      assert.ok(!timedOut.ok);
      assert.match(timedOut.error, /scanner/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
