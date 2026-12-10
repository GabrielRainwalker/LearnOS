/**
 * S-189 — the local gate catches what only CI caught.
 *
 * The project targets `lib: ["ES2022"]`, but only CI type-checked
 * `extensions/`, so an ES2023 API could land in `extensions/` and fail
 * `runtime (pi)` after the PR was already open. These tests are the local
 * guard: they need no Pi package, no model and no network.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const SCANNED_DIRS = ["src", "extensions", "web"] as const;
const SHIM_PATH = join(ROOT, "types", "pi-shim.d.ts");
const PI_MODULE = "@earendil-works/pi-coding-agent";

/** An API above the project's ES2022 target, with the shape that finds it. */
interface ForbiddenApi {
  name: string;
  pattern: RegExp;
}

const FORBIDDEN_APIS: readonly ForbiddenApi[] = [
  { name: "findLast", pattern: /\bfindLast\b/ },
  { name: "findLastIndex", pattern: /\bfindLastIndex\b/ },
  { name: "toSorted", pattern: /\btoSorted\b/ },
  { name: "toReversed", pattern: /\btoReversed\b/ },
  { name: "toSpliced", pattern: /\btoSpliced\b/ },
  { name: "Array.prototype.with", pattern: /\.with\s*\(/ },
  { name: "Object.groupBy", pattern: /\bObject\s*\.\s*groupBy\b/ },
  { name: "Map.groupBy", pattern: /\bMap\s*\.\s*groupBy\b/ },
  { name: "Promise.withResolvers", pattern: /\bPromise\s*\.\s*withResolvers\b/ },
  { name: "Array.fromAsync", pattern: /\bArray\s*\.\s*fromAsync\b/ },
  { name: "String.prototype.isWellFormed", pattern: /\.isWellFormed\b/ },
];

export interface Violation {
  file: string;
  line: number;
  column: number;
  api: string;
}

/**
 * Blanks comments and string/template literals, keeping the line breaks so a
 * later match still reports the original line. Quotes inside them never reach
 * the scan; regex literals are left alone (none of the APIs looks like one).
 */
function withoutCommentsAndStrings(source: string): string {
  const chars = [...source];
  const blank = (from: number, to: number): void => {
    for (let i = from; i < to; i++) {
      if (chars[i] !== "\n" && chars[i] !== "\r") chars[i] = " ";
    }
  };
  let i = 0;
  while (i < source.length) {
    const char = source[i];
    const next = source[i + 1];
    if (char === "/" && next === "/") {
      const end = source.indexOf("\n", i);
      const stop = end === -1 ? source.length : end;
      blank(i, stop);
      i = stop;
      continue;
    }
    if (char === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2);
      const stop = end === -1 ? source.length : end + 2;
      blank(i, stop);
      i = stop;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      const quote = char;
      let stop = i + 1;
      while (stop < source.length) {
        if (source[stop] === "\\") {
          stop += 2;
          continue;
        }
        if (source[stop] === quote) {
          stop++;
          break;
        }
        if (quote !== "`" && source[stop] === "\n") break; // an unterminated one-line string
        stop++;
      }
      blank(i, Math.min(stop, source.length));
      i = stop;
      continue;
    }
    i++;
  }
  return chars.join("");
}

/** Every ES2023+ API use in `source`, located by line and column. */
export function findForbiddenApis(source: string): Violation[] {
  const scan = withoutCommentsAndStrings(source);
  const violations: Violation[] = [];
  for (const api of FORBIDDEN_APIS) {
    const pattern = new RegExp(api.pattern.source, "g");
    for (const match of scan.matchAll(pattern)) {
      const before = scan.slice(0, match.index);
      const line = before.split("\n").length;
      const column = match.index - before.lastIndexOf("\n");
      violations.push({ file: "", line, column, api: api.name });
    }
  }
  return violations.sort((a, b) => a.line - b.line || a.column - b.column);
}

function isScannedFile(path: string): boolean {
  return path.endsWith(".ts") || path.endsWith(".js");
}

function walk(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir).sort()) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      files.push(...walk(path));
    } else if (isScannedFile(path)) {
      files.push(path);
    }
  }
  return files;
}

function scannedFiles(): string[] {
  return SCANNED_DIRS.flatMap((dir) => walk(join(ROOT, dir)));
}

function scanProject(): Violation[] {
  const violations: Violation[] = [];
  for (const path of scannedFiles()) {
    const source = readFileSync(path, "utf8");
    for (const violation of findForbiddenApis(source)) {
      violations.push({ ...violation, file: relative(ROOT, path) });
    }
  }
  return violations;
}

function piImportsFromExtensions(): string[] {
  const names = new Set<string>();
  const pattern = /import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*["']@earendil-works\/pi-coding-agent["']/g;
  for (const path of walk(join(ROOT, "extensions"))) {
    const source = readFileSync(path, "utf8");
    for (const match of source.matchAll(pattern)) {
      for (const raw of (match[1] ?? "").split(",")) {
        const name = raw
          .trim()
          .replace(/^type\s+/, "")
          .split(/\s+as\s+/)[0]
          ?.trim();
        if (name) names.add(name);
      }
    }
  }
  return [...names].sort();
}

/** The names the shim declares inside `declare module "@earendil-works/pi-coding-agent"`. */
function shimDeclarations(): Set<string> {
  const shim = readFileSync(SHIM_PATH, "utf8");
  const start = shim.indexOf(`declare module "${PI_MODULE}"`);
  assert.notEqual(start, -1, `types/pi-shim.d.ts must declare the ${PI_MODULE} module`);
  const end = shim.indexOf("\n}", start);
  const body = shim.slice(start, end === -1 ? undefined : end);
  const declared = new Set<string>();
  const pattern =
    /export\s+(?:declare\s+)?(?:abstract\s+)?(?:type|interface|class|function|const|namespace|enum)\s+([A-Za-z_$][\w$]*)/g;
  for (const match of body.matchAll(pattern)) {
    if (match[1]) declared.add(match[1]);
  }
  return declared;
}

test("no file under src, extensions or web uses an API above ES2022", () => {
  const violations = scanProject();
  const report = violations.map((v) => `${v.file}:${v.line}:${v.column} uses ${v.api}`).join("\n");
  assert.deepEqual(
    violations,
    [],
    `${violations.length} API(s) above ES2022 (lib target is ES2022):\n${report}\nRewrite them with ES2022 APIs.`,
  );
});

test("mentions inside comments and strings are ignored", () => {
  const source = [
    "// findLast in a line comment",
    "/* toSorted, toReversed, toSpliced and Object.groupBy in a block comment */",
    'const a = "findLast";',
    "const b = 'Map.groupBy(1)';",
    "const c = `Promise.withResolvers() and .with(0)`;",
    'const d = "Array.fromAsync";',
    'const e = "isWellFormed";',
    "const kept = [3, 1].sort((x, y) => x - y);",
  ].join("\n");
  assert.deepEqual(findForbiddenApis(source), []);

  const positive = ["const sorted = [3, 1].toSorted();", 'const f = "toSorted";'].join("\n");
  assert.deepEqual(findForbiddenApis(positive), [{ file: "", line: 1, column: 23, api: "toSorted" }]);
});

test("the shim covers every Pi export imported by extensions/", () => {
  const imported = piImportsFromExtensions();
  assert.ok(imported.length > 0, "extensions/ imports at least one Pi type");
  const declared = shimDeclarations();
  const missing = imported.filter((name) => !declared.has(name));
  assert.deepEqual(
    missing,
    [],
    `types/pi-shim.d.ts is missing Pi exports: ${missing.join(", ")}. Run \`node --import tsx scripts/gen-pi-shim.ts\`.`,
  );
});
