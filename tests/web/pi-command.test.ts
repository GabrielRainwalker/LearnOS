/**
 * S-118 — `npm run web` starts Pi on Windows. Resolution is pure: the tests
 * inject `exists` and `readJson`, so no Node, npm or Pi install is needed.
 */
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";

import { resolvePiCommand } from "../../web/pi-command.ts";

const RPC_ARGS = ["--mode", "rpc", "--no-session", "--approve"] as const;
const PACKAGE_PARTS = ["@earendil-works", "pi-coding-agent"] as const;

/** A virtual filesystem: only the keys that exist, and the package.json payloads. */
function virtualFiles(files: Record<string, unknown>): {
  exists: (path: string) => boolean;
  readJson: (path: string) => unknown;
} {
  return {
    exists: (path) => Object.hasOwn(files, path),
    readJson: (path) => {
      if (!Object.hasOwn(files, path)) throw new Error(`missing ${path}`);
      return files[path];
    },
  };
}

function packageJson(bin: unknown): unknown {
  return { name: "@earendil-works/pi-coding-agent", version: "1.5.2", bin };
}

describe("resolvePiCommand", () => {
  it("a .js LEARNING_OS_PI_BIN runs through the current node", () => {
    const bin = join(tmpdir(), "pi", "dist", "bundle", "cli.js");
    const command = resolvePiCommand(
      RPC_ARGS,
      { LEARNING_OS_PI_BIN: bin },
      "linux",
      () => false,
      () => {
        throw new Error("package.json must not be read when LEARNING_OS_PI_BIN is set");
      },
    );

    assert.equal(command.file, process.execPath);
    assert.deepEqual(command.args, [bin, ...RPC_ARGS]);
  });

  it("a .cmd LEARNING_OS_PI_BIN is refused with a message, never run through a shell", () => {
    const bin = join(tmpdir(), "npm", "pi.cmd");
    assert.throws(
      () =>
        resolvePiCommand(
          RPC_ARGS,
          { LEARNING_OS_PI_BIN: bin },
          "win32",
          () => false,
          () => undefined,
        ),
      (error: Error) => {
        assert.match(error.message, /LEARNING_OS_PI_BIN/);
        assert.match(error.message, /\.js/);
        assert.match(error.message, /shell/i);
        return true;
      },
    );
  });

  it("on win32 with nothing set, the global npm package's bin script under APPDATA is used", () => {
    const appData = join(tmpdir(), "learning-os-appdata");
    const packagePath = join(appData, "npm", "node_modules", ...PACKAGE_PARTS, "package.json");
    const script = join(dirname(packagePath), "dist", "bundle", "cli.js");
    const { exists, readJson } = virtualFiles({
      [packagePath]: packageJson({ pi: join("dist", "bundle", "cli.js") }),
    });

    const command = resolvePiCommand(RPC_ARGS, { APPDATA: appData }, "win32", exists, readJson);

    assert.equal(command.file, process.execPath);
    assert.deepEqual(command.args, [script, ...RPC_ARGS]);
  });

  it("on linux with nothing set, the local node_modules package is preferred to the global one", () => {
    const localPackage = join(process.cwd(), "node_modules", ...PACKAGE_PARTS, "package.json");
    const prefix = join(tmpdir(), "learning-os-prefix");
    const globalPackage = join(prefix, "lib", "node_modules", ...PACKAGE_PARTS, "package.json");
    const { exists, readJson } = virtualFiles({
      [localPackage]: packageJson({ pi: "dist/bundle/local-cli.js" }),
      [globalPackage]: packageJson({ pi: "dist/bundle/global-cli.js" }),
    });

    const command = resolvePiCommand(RPC_ARGS, { npm_config_prefix: prefix }, "linux", exists, readJson);

    assert.equal(command.file, process.execPath);
    assert.deepEqual(command.args, [join(dirname(localPackage), "dist", "bundle", "local-cli.js"), ...RPC_ARGS]);
  });

  it("when no Pi is found the error names LEARNING_OS_PI_BIN", () => {
    const prefix = join(tmpdir(), "learning-os-empty-prefix");
    assert.throws(
      () =>
        resolvePiCommand(
          RPC_ARGS,
          { npm_config_prefix: prefix },
          "linux",
          () => false,
          () => undefined,
        ),
      /LEARNING_OS_PI_BIN/,
    );
  });
});
