/**
 * S-193 — a filesystem path is never derived from `URL.pathname`.
 *
 * On Windows `new URL(import.meta.url).pathname` is `/C:/…` with percent
 * escapes, so joining it produces `C:\C:\…` paths that do not exist. The
 * portable spelling is `fileURLToPath`. This lint test is the local guard: it
 * needs no platform, no Pi package and no network.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const SCANNED_DIRS = ["src", "extensions", "web", "tests", "scripts"] as const;
const SOURCE_FILE = /\.(?:ts|mts|cts|js|mjs|cjs)$/u;
/** A URL built from the module's own location: `new URL("…", import.meta.url)`. */
const FILE_URL_EXPRESSION = /new\s+URL\s*\((?:[^()]|\([^()]*\))*?import\.meta\.url(?:[^()]|\([^()]*\))*?\)/gsu;
/** A binding whose value is that URL, so a later `name.pathname` is the same bug. */
const FILE_URL_BINDING =
  /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*new\s+URL\s*\((?:[^;]*?)import\.meta\.url(?:[^;]*?)\)\s*;/gsu;

/** Every file under `dir` this test scans. */
function sourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "public") continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...sourceFiles(path));
    else if (SOURCE_FILE.test(entry.name)) files.push(path);
  }
  return files;
}

function lineOf(source: string, index: number): number {
  return source.slice(0, index).split("\n").length;
}

/**
 * Every `pathname` read of a URL built from `import.meta.url`, located by line.
 * A direct `new URL(…).pathname` and a bound `const X = new URL(…); X.pathname`
 * are both reported; `.pathname` of a request URL is not the same thing.
 */
export function importUrlPathnames(source: string): number[] {
  const lines: number[] = [];
  for (const match of source.matchAll(FILE_URL_EXPRESSION)) {
    const after = source.slice((match.index ?? 0) + match[0].length);
    if (/^\s*\.\s*pathname\b/u.test(after)) lines.push(lineOf(source, match.index ?? 0));
  }
  for (const match of source.matchAll(FILE_URL_BINDING)) {
    const name = match[1];
    if (name === undefined) continue;
    const use = new RegExp(`\\b${name}\\s*\\.\\s*pathname\\b`, "gu");
    for (const found of source.matchAll(use)) lines.push(lineOf(source, found.index ?? 0));
  }
  return [...new Set(lines)].sort((left, right) => left - right);
}

function violations(): string[] {
  const found: string[] = [];
  // This file holds the forbidden spelling as data for its own self-test.
  const self = fileURLToPath(import.meta.url);
  for (const dir of SCANNED_DIRS) {
    for (const path of sourceFiles(join(ROOT, dir))) {
      if (path === self) continue;
      for (const line of importUrlPathnames(readFileSync(path, "utf8"))) {
        found.push(`${relative(ROOT, path)}:${line}`);
      }
    }
  }
  return found;
}

describe("S-193 — portable paths", () => {
  it("no file derives a filesystem path from import.meta.url pathname", () => {
    assert.deepEqual(
      violations(),
      [],
      "use fileURLToPath(new URL(…, import.meta.url)) instead of .pathname; " +
        "on Windows .pathname is /C:/… with percent escapes",
    );
  });

  it("the scan flags a direct or bound pathname and ignores a request URL", () => {
    assert.deepEqual(
      importUrlPathnames(
        'const here = new URL("../x/", import.meta.url).pathname;\n' +
          'const dir = new URL("../y/", import.meta.url);\nconst file = dir.pathname;\n' +
          'const kept = fileURLToPath(dir);\nconst request = new URL("/api/x", "http://127.0.0.1");\n' +
          "const path = request.pathname;",
      ),
      [1, 3],
    );
  });

  it("the check script never spawns node_modules/.bin directly", () => {
    const packageJson = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
      scripts?: Record<string, string>;
    };
    // `node_modules/.bin/tsc` is a POSIX shell script on Windows; only `tsc.cmd`
    // runs there, and spawnSync without a shell runs neither. Spawn TypeScript
    // through `process.execPath` instead.
    const spawnsBin = /spawnSync\s*\([^)]*\.bin\//u;
    for (const [name, script] of Object.entries(packageJson.scripts ?? {})) {
      assert.doesNotMatch(script, spawnsBin, `script "${name}" must not spawn a .bin/ path directly`);
    }
  });
});
