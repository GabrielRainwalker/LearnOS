/**
 * S-217 — the running site notices that the code on disk changed and offers a
 * restart through the S-202 launcher.
 *
 * The version is the commit `.git/HEAD` names, read from the files themselves;
 * no `git` process is ever spawned. When the repository is not a git checkout
 * the fallback is a hash of the mtimes of `web/`, `extensions/` and `src/`.
 *
 * Pi is a tiny fake executable that drains stdin: these tests never prompt.
 */
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { ensureProfile, profilePaths } from "../../src/state/profiles.ts";
import { readCodeVersion, readHeadCommit } from "../../web/code-version.ts";
import { saveSyncSettings } from "../../web/config.ts";
import { type RunningWebServer, readWebInstance, startWebServer } from "../../web/server.ts";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const APP_URL = new URL("../../web/public/app.js", import.meta.url).href;
const CODE_VERSION_SOURCE = fileURLToPath(new URL("../../web/code-version.ts", import.meta.url));

const FAKE_PI = `#!/usr/bin/env node
// Fake Pi for tests/web/code-version.test.ts: this suite never prompts.
process.stdin.resume();
process.stdin.on("data", () => {});
process.stdin.on("end", () => process.exit(0));
`;

interface JsonResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: Record<string, unknown>;
}

interface BannerNotice {
  text: string;
  action: string | null;
  confirm: string | null;
}

interface AppModule {
  versionBannerNotice(version: unknown): BannerNotice | null;
}

const REQUEST_TIMEOUT_MS = 10_000;

let tempDir = "";
let fakePi = "";

before(() => {
  tempDir = mkdtempSync(join(tmpdir(), "learning-os-code-version-"));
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

/** A fake checkout: `.git/HEAD` names a branch whose ref file holds the commit. */
function makeGitRepo(name: string, commit: string): string {
  const root = join(tempDir, name);
  mkdirSync(join(root, ".git", "refs", "heads"), { recursive: true });
  writeFileSync(join(root, ".git", "HEAD"), "ref: refs/heads/main\n", "utf8");
  writeFileSync(join(root, ".git", "refs", "heads", "main"), `${commit}\n`, "utf8");
  return root;
}

function writeCommit(root: string, commit: string): void {
  writeFileSync(join(root, ".git", "refs", "heads", "main"), `${commit}\n`, "utf8");
}

function start(dataDir: string, workspace: string, repoRoot: string, launcher: boolean): Promise<RunningWebServer> {
  return startWebServer({ port: 0, workspace, dataDir, repoRoot, launcher, piBin: fakePi });
}

function jsonRequest(
  origin: string,
  path: string,
  options: { method?: string; token?: string } = {},
): Promise<JsonResponse> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    if (options.token !== undefined) headers["X-Learning-OS-Token"] = options.token;
    const request = httpRequest(new URL(path, origin), { method: options.method ?? "GET", headers }, (response) => {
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
    });
    request.setTimeout(REQUEST_TIMEOUT_MS, () => request.destroy(new Error("request timed out")));
    request.on("error", reject);
    request.end();
  });
}

async function waitFor(check: () => boolean, message: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail(message);
}

function waitForExit(child: ChildProcess): Promise<number | null> {
  return new Promise((resolve) => child.once("exit", (code) => resolve(code)));
}

describe("S-217 — the site notices its code is out of date", () => {
  it("reads the commit from .git/HEAD and refs without spawning git", () => {
    const commit = "1".repeat(40);
    const root = makeGitRepo("git-ref", commit);
    assert.equal(readHeadCommit(root), commit, "HEAD names a branch, the ref file holds the commit");
    assert.deepEqual(readCodeVersion(root), { version: `git:${commit}`, source: "git" });

    const packedRoot = join(tempDir, "git-packed");
    mkdirSync(join(packedRoot, ".git"), { recursive: true });
    writeFileSync(join(packedRoot, ".git", "HEAD"), "ref: refs/heads/main\n", "utf8");
    writeFileSync(
      join(packedRoot, ".git", "packed-refs"),
      `# pack-refs with: peeled fully-peeled sorted\n${"2".repeat(40)} refs/heads/main\n`,
      "utf8",
    );
    assert.equal(readHeadCommit(packedRoot), "2".repeat(40), "a missing ref file falls back to packed-refs");

    const detachedRoot = join(tempDir, "git-detached");
    mkdirSync(join(detachedRoot, ".git"), { recursive: true });
    writeFileSync(join(detachedRoot, ".git", "HEAD"), `${"3".repeat(40)}\n`, "utf8");
    assert.equal(readHeadCommit(detachedRoot), "3".repeat(40), "a detached HEAD holds the commit itself");

    const source = readFileSync(CODE_VERSION_SOURCE, "utf8");
    assert.doesNotMatch(
      source,
      /from\s+"node:child_process"|require\(["']node:child_process["']\)/,
      "the version is read from the files, never by spawning git",
    );
  });

  it("falls back to a hash of the mtimes when the checkout has no .git", () => {
    const root = join(tempDir, "no-git");
    mkdirSync(join(root, "src"), { recursive: true });
    mkdirSync(join(root, "web"), { recursive: true });
    mkdirSync(join(root, "extensions"), { recursive: true });
    writeFileSync(join(root, "src", "module.ts"), "export const value = 1;\n", "utf8");
    writeFileSync(join(root, "web", "server.ts"), "export const server = 1;\n", "utf8");

    const first = readCodeVersion(root);
    assert.equal(first.source, "mtimes");
    assert.match(first.version, /^mtimes:[0-9a-f]{64}$/);
    assert.deepEqual(readCodeVersion(root), first, "an untouched tree keeps the same version");

    const later = new Date(Date.now() + 5_000);
    utimesSync(join(root, "src", "module.ts"), later, later);
    assert.notEqual(readCodeVersion(root).version, first.version, "a changed mtime changes the version");
  });

  it("a changed HEAD makes /api/version stale and shows the banner", async () => {
    const first = "a".repeat(40);
    const second = "b".repeat(40);
    const repoRoot = makeGitRepo("stale-repo", first);
    const { dataDir, workspace } = makeDataDir("stale");
    const running = await start(dataDir, workspace, repoRoot, true);
    try {
      const origin = `http://127.0.0.1:${running.port}`;
      const fresh = await jsonRequest(origin, "/api/version", { token: running.token });
      assert.equal(fresh.status, 200);
      assert.equal(fresh.body["running"], `git:${first}`);
      assert.equal(fresh.body["onDisk"], `git:${first}`);
      assert.equal(fresh.body["stale"], false, "the running code is the code on disk");
      assert.equal(fresh.body["launcher"], true);

      writeCommit(repoRoot, second);
      const stale = await jsonRequest(origin, "/api/version", { token: running.token });
      assert.equal(stale.body["running"], `git:${first}`, "the running server keeps the version it loaded");
      assert.equal(stale.body["onDisk"], `git:${second}`);
      assert.equal(stale.body["stale"], true, "a git pull is visible without restarting");

      const app = (await import(APP_URL)) as AppModule;
      const notice = app.versionBannerNotice(stale.body);
      assert.ok(notice !== null, "a stale site shows the banner");
      assert.match(notice.text, /há uma versão nova do Learning_OS/);
      assert.match(notice.text, /git pull feito/);
      assert.equal(notice.action, "Reiniciar agora");
      assert.equal(app.versionBannerNotice(fresh.body), null, "the up-to-date site shows no banner");
    } finally {
      await running.close();
    }
  });

  it("/api/restart needs the token, exports first and exits with 75", async () => {
    const { dataDir } = makeDataDir("restart");
    const repoRoot = makeGitRepo("restart-repo", "c".repeat(40));
    const folder = join(tempDir, "sync-folder-restart");
    const logFile = join(dataDir, "logs", "web.log");
    mkdirSync(folder, { recursive: true });
    mkdirSync(dirname(logFile), { recursive: true });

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

    const child = spawn(process.execPath, ["--import", "tsx", "web/server.ts"], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        LEARNING_OS_DATA_DIR: dataDir,
        LEARNING_OS_PROFILE_DIR: paths.dir,
        LEARNING_OS_CODE_ROOT: repoRoot,
        LEARNING_OS_WEB_LOG: logFile,
        LEARNING_OS_PI_BIN: fakePi,
      },
      stdio: "ignore",
    });
    try {
      await waitFor(() => readWebInstance(dataDir) !== null, "the server publishes its instance file");
      const instance = readWebInstance(dataDir);
      assert.ok(instance !== null);
      const origin = `http://127.0.0.1:${instance.port}`;

      const refused = await jsonRequest(origin, "/api/restart", { method: "POST" });
      assert.equal(refused.status, 401, "restart without the token is refused");

      const accepted = await jsonRequest(origin, "/api/restart", { method: "POST", token: instance.token });
      assert.equal(accepted.status, 200);
      assert.equal(accepted.body["exported"], true, "Exportar ao sair ran before the exit");

      assert.equal(await waitForExit(child), 75, "the launcher reads exit code 75 as restart");
      const manifest = join(folder, "learning-os-sync", "default", "manifest.json");
      assert.ok(readFileSync(manifest).length > 0, "the bundle is on disk when the server exits");
    } finally {
      if (child.exitCode === null) child.kill();
    }
  });

  it("without the launcher the banner shows no restart button", async () => {
    const { dataDir, workspace } = makeDataDir("no-launcher");
    const repoRoot = makeGitRepo("no-launcher-repo", "d".repeat(40));
    const running = await start(dataDir, workspace, repoRoot, false);
    try {
      const origin = `http://127.0.0.1:${running.port}`;
      const version = await jsonRequest(origin, "/api/version", { token: running.token });
      assert.equal(version.body["launcher"], false);

      const app = (await import(APP_URL)) as AppModule;
      const notice = app.versionBannerNotice({ ...version.body, stale: true });
      assert.ok(notice !== null, "the banner still tells the learner the code changed");
      assert.match(notice.text, /feche e rode npm run web de novo/);
      assert.equal(notice.action, null, "npm run web cannot restart itself; no button is shown");
      assert.equal(notice.confirm, null);

      const refused = await jsonRequest(origin, "/api/restart", { method: "POST", token: running.token });
      assert.equal(refused.status, 409, "the endpoint refuses without the launcher watching the exit code");
    } finally {
      await running.close();
    }
  });
});
