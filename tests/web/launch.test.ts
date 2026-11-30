/**
 * S-130 — one command starts the system with the extension loaded.
 *
 * Resolution is pure where it can be (`readLocalConfig`, `launchEnv`,
 * `extensionArgs`), so these tests need neither an installed Pi nor a learner
 * profile. The last test spawns a fake Pi only to read the argv the real RPC
 * bridge builds.
 */
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { resolveDataDir } from "../../src/state/data-dir.ts";
import { extensionArgs, launchEnv, readLocalConfig } from "../../web/launch.ts";
import { type PiRecord, PiRpc } from "../../web/pi-rpc.ts";

const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));

describe("readLocalConfig", () => {
  it("returns an empty object when the local file is missing", () => {
    assert.deepEqual(
      readLocalConfig(REPO_ROOT, () => null),
      {},
    );
  });

  it("reads dataDir and popplerDir from learnos.local.json", () => {
    const config = readLocalConfig(REPO_ROOT, (path) => {
      assert.equal(path, join(REPO_ROOT, "learnos.local.json"));
      return JSON.stringify({ dataDir: "D:/LearnOS", popplerDir: "C:/poppler/bin", ignored: 1 });
    });

    assert.deepEqual(config, { dataDir: "D:/LearnOS", popplerDir: "C:/poppler/bin" });
  });
});

describe("extensionArgs", () => {
  it("extensionArgs adds --extension with the repo root when Pi settings do not list it", () => {
    assert.deepEqual(extensionArgs(REPO_ROOT, undefined), ["--extension", REPO_ROOT]);
    assert.deepEqual(extensionArgs(REPO_ROOT, { packages: ["npm:@example/pi-tools"] }), ["--extension", REPO_ROOT]);
    assert.deepEqual(extensionArgs(REPO_ROOT, { packages: ["git:github.com/GabrielRainwalker/LearnOS@v2/pi"] }), [
      "--extension",
      REPO_ROOT,
    ]);
  });

  it("extensionArgs adds nothing when the repo is already a configured package", () => {
    assert.deepEqual(extensionArgs(REPO_ROOT, { packages: [REPO_ROOT] }), []);
    assert.deepEqual(extensionArgs(REPO_ROOT, { packages: [{ source: REPO_ROOT }] }), []);
    assert.deepEqual(extensionArgs(`${REPO_ROOT}/`, { packages: [REPO_ROOT] }), []);
    assert.deepEqual(
      extensionArgs(REPO_ROOT, { extensions: [join(REPO_ROOT, "extensions", "learning-os", "index.ts")] }),
      [],
    );
  });
});

describe("launchEnv", () => {
  it("launchEnv prefers the environment, then learnos.local.json, then the platform default", () => {
    const home = join(tmpdir(), "learning-os-home");

    const fromEnvironment = launchEnv(
      { PATH: "/bin", LEARNING_OS_DATA_DIR: "/env/data" },
      { dataDir: "/local/data" },
      "linux",
      home,
    );
    assert.equal(fromEnvironment["LEARNING_OS_DATA_DIR"], "/env/data");
    assert.equal(fromEnvironment["PATH"], "/bin");

    const fromLocalFile = launchEnv({ PATH: "/bin" }, { dataDir: "/local/data" }, "linux", home);
    assert.equal(fromLocalFile["LEARNING_OS_DATA_DIR"], "/local/data");

    const fromPosixDefault = launchEnv({ PATH: "/bin" }, {}, "linux", home);
    assert.equal(fromPosixDefault["LEARNING_OS_DATA_DIR"], join(home, ".local", "share", "learnos"));

    const appData = join(tmpdir(), "learning-os-appdata");
    const fromWindowsDefault = launchEnv({ LOCALAPPDATA: appData }, {}, "win32", home);
    assert.equal(fromWindowsDefault["LEARNING_OS_DATA_DIR"], join(appData, "LearnOS"));

    const popplerFromEnvironment = launchEnv(
      { LEARNING_OS_POPPLER_DIR: "/env/poppler" },
      { popplerDir: "/local/poppler" },
      "linux",
      home,
    );
    assert.equal(popplerFromEnvironment["LEARNING_OS_POPPLER_DIR"], "/env/poppler");

    const popplerFromLocalFile = launchEnv({}, { popplerDir: "/local/poppler" }, "linux", home);
    assert.equal(popplerFromLocalFile["LEARNING_OS_POPPLER_DIR"], "/local/poppler");

    const withoutPoppler = launchEnv({}, {}, "linux", home);
    assert.equal(withoutPoppler["LEARNING_OS_POPPLER_DIR"], undefined);
  });

  it("launchEnv never introduces an API key variable", () => {
    const input = { PATH: "/bin", KIMI_API_KEY: "already-in-the-environment" };
    const output = launchEnv(input, { dataDir: "/local/data", popplerDir: "/local/poppler" }, "linux", "/home/learner");

    assert.equal(output["KIMI_API_KEY"], "already-in-the-environment");
    assert.equal(output["PATH"], "/bin");

    const introduced = Object.keys(output).filter((key) => !Object.hasOwn(input, key));
    assert.deepEqual(introduced.sort(), ["LEARNING_OS_DATA_DIR", "LEARNING_OS_POPPLER_DIR"]);
    for (const key of introduced) assert.doesNotMatch(key, /key|token|secret|password/i);

    assert.deepEqual(Object.keys(input), ["PATH", "KIMI_API_KEY"], "the caller's environment is not mutated");
  });

  it("the default data dir equals resolveDataDir, including XDG_DATA_HOME", () => {
    const home = join(tmpdir(), "learning-os-launch-home");
    const xdg = join(tmpdir(), "learning-os-xdg-data");
    const withXdg = { PATH: "/bin", XDG_DATA_HOME: xdg };

    assert.equal(launchEnv(withXdg, {}, "linux", home)["LEARNING_OS_DATA_DIR"], resolveDataDir(withXdg, "linux"));
    assert.equal(launchEnv(withXdg, {}, "linux", home)["LEARNING_OS_DATA_DIR"], join(xdg, "learnos"));
    assert.equal(
      launchEnv({}, {}, "linux", home)["LEARNING_OS_DATA_DIR"],
      resolveDataDir({ XDG_DATA_HOME: join(home, ".local", "share") }, "linux"),
    );
  });
});

describe("web RPC launch", () => {
  it("the web RPC args include the extension", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "learning-os-launch-"));
    const workspace = join(tempDir, "workspace");
    const fakePi = join(tempDir, "fake-pi.mjs");
    mkdirSync(workspace, { recursive: true });
    writeFileSync(
      fakePi,
      `#!/usr/bin/env node
process.stdout.write(JSON.stringify({ type: "argv", argv: process.argv.slice(2) }) + "\\n", () => process.exit(0));
`,
      "utf8",
    );
    chmodSync(fakePi, 0o755);

    const pi = new PiRpc({ workspace, bin: fakePi, env: {} });
    try {
      const record = await new Promise<PiRecord>((resolveRecord, reject) => {
        const timer = setTimeout(() => reject(new Error("fake Pi did not print its argv")), 5_000);
        pi.onEvent((event) => {
          if (event["type"] !== "argv") return;
          clearTimeout(timer);
          resolveRecord(event);
        });
      });

      const argv = record["argv"];
      assert.ok(Array.isArray(argv));
      const args = argv as string[];
      assert.equal(args.includes("--mode"), true);
      assert.equal(args.includes("rpc"), true);
      const extensionIndex = args.indexOf("--extension");
      assert.notEqual(extensionIndex, -1, "the web child must load the extension explicitly");
      assert.equal(args[extensionIndex + 1], REPO_ROOT);
    } finally {
      await pi.dispose();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
