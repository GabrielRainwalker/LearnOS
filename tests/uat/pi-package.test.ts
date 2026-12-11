/**
 * S-205 — the UAT runners find Pi on Windows.
 *
 * `resolvePiPackage` is pure: `exists`, `readJson`, `resolveFromProject` and
 * `npmGlobalRoot` are injected, so a Windows machine is described without one
 * and no npm ever runs. The last test is a static check of `scripts/uat/`.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { PI_PACKAGE, piPackageMissingMessage, resolvePiPackage } from "../../scripts/uat/pi-package.ts";

const UAT_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts", "uat");
const PACKAGE_PARTS = ["@earendil-works", "pi-coding-agent"] as const;
const RUNNERS = ["run-auto.ts", "run-live.ts", "bakeoff.ts"] as const;
/** A bare `npm` executable: the spelling that is ENOENT on Windows. */
const BARE_NPM_CALL = /(?:execFileSync|spawnSync)\s*\(\s*["'`]npm["'`]/u;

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

function projectEntry(): string {
  return join(tmpdir(), "learning-os-s205-project", "node_modules", ...PACKAGE_PARTS, "dist", "index.js");
}

function appDataPackageDir(): string {
  return join(tmpdir(), "learning-os-s205-appdata", "npm", "node_modules", ...PACKAGE_PARTS);
}

describe("S-205 — Pi resolution for the UAT runners", () => {
  it("on win32 the APPDATA global install is found without spawning npm", () => {
    const appData = join(tmpdir(), "learning-os-s205-appdata");
    const packageJson = join(appDataPackageDir(), "package.json");
    const { exists, readJson } = virtualFiles({ [packageJson]: { version: "1.5.2" } });
    let npmCalls = 0;

    const search = resolvePiPackage({
      platform: "win32",
      env: { APPDATA: appData },
      exists,
      readJson,
      resolveFromProject: () => undefined,
      npmGlobalRoot: () => {
        npmCalls += 1;
        throw new Error("npm must never run on win32");
      },
    });

    assert.equal(search.found?.entry, join(appDataPackageDir(), "dist", "index.js"));
    assert.equal(search.found?.version, "1.5.2");
    assert.equal(npmCalls, 0);
    assert.ok(search.tried.includes(appDataPackageDir()));
  });

  it("a project install wins over the global one", () => {
    const entry = projectEntry();
    const projectManifest = join(dirname(dirname(entry)), "package.json");
    const globalPackageJson = join(appDataPackageDir(), "package.json");
    const { exists, readJson } = virtualFiles({
      [projectManifest]: { version: "9.9.9" },
      [globalPackageJson]: { version: "1.5.2" },
    });

    const search = resolvePiPackage({
      platform: "win32",
      env: { APPDATA: join(tmpdir(), "learning-os-s205-appdata") },
      exists,
      readJson,
      resolveFromProject: () => entry,
      npmGlobalRoot: () => {
        throw new Error("npm must never run on win32");
      },
    });

    assert.equal(search.found?.entry, entry);
    assert.equal(search.found?.version, "9.9.9");
    assert.deepEqual(search.tried, [projectManifest]);
  });

  it("when nothing is found the message lists the paths tried", () => {
    const appData = join(tmpdir(), "learning-os-s205-empty");
    const search = resolvePiPackage({
      platform: "win32",
      env: { APPDATA: appData },
      exists: () => false,
      readJson: () => {
        throw new Error("nothing exists");
      },
      resolveFromProject: () => undefined,
      npmGlobalRoot: () => {
        throw new Error("npm must never run on win32");
      },
    });

    assert.equal(search.found, undefined);
    const message = piPackageMissingMessage(search);
    assert.ok(message.includes(PI_PACKAGE));
    assert.ok(message.includes(join(appData, "npm", "node_modules", ...PACKAGE_PARTS)));
    assert.match(message, /instale.*globalmente/iu);
    assert.match(message, /LEARNING_OS_PI_BIN/u);
  });

  it("no uat runner calls execFileSync or spawnSync with a bare npm on win32", () => {
    for (const name of RUNNERS) {
      const source = readFileSync(join(UAT_DIR, name), "utf8");
      assert.doesNotMatch(source, BARE_NPM_CALL, `${name} must resolve Pi through pi-package.ts, never a bare npm`);
      assert.match(source, /resolvePiPackage/u, `${name} must use the shared Pi resolver`);
    }

    for (const name of readdirSync(UAT_DIR).filter((entry) => entry.endsWith(".ts"))) {
      const source = readFileSync(join(UAT_DIR, name), "utf8");
      assert.doesNotMatch(source, /shell\s*:\s*true/u, `${name} must never spawn through a shell`);
    }
  });
});
