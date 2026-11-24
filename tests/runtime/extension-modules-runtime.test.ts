/**
 * S-54 — the extension bridge is split into modules; composition stays in
 * `index.ts` and behaviour does not change.
 *
 * The static tests run everywhere. The order test drives the real Pi runtime,
 * so it is skipped unless Pi is installed and the runtime suite is enabled:
 *   LEARNING_OS_RUNTIME_TESTS=1 npm run test:runtime
 */
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { ADAPTIVE_COMMANDS } from "./expected-registrations/adaptive.ts";
import { CORE_COMMANDS } from "./expected-registrations/core.ts";
import { COURSE_COMMANDS } from "./expected-registrations/course.ts";
import { DATA_COMMANDS } from "./expected-registrations/data.ts";
import { SOURCES_COMMANDS } from "./expected-registrations/sources.ts";
import { TOOLS } from "./expected-registrations/tools.ts";
import { createStubModel, loadPiRuntime, openLearningOsSession } from "./stub-model.ts";

const RUNTIME = process.env["LEARNING_OS_RUNTIME_TESTS"] === "1";
const EXTENSION_DIR = fileURLToPath(new URL("../../extensions/learning-os", import.meta.url));
const INDEX_FILE = join(EXTENSION_DIR, "index.ts");
const COMMANDS_DIR = join(EXTENSION_DIR, "commands");
/**
 * Pi types the extension modules at load time, so they stay out of the plain
 * `tsc` program (`tsconfig.json` excludes `extensions/`). The names module is
 * imported through a variable URL, which TypeScript does not follow statically.
 */
const NAMES_URL = new URL("../../extensions/learning-os/commands/names.ts", import.meta.url).href;

interface NamesModule {
  COMMANDS: Record<string, string>;
  LEARNING_OS_COMMANDS: readonly string[];
}

let namesModule: Promise<NamesModule> | undefined;

function loadNames(): Promise<NamesModule> {
  namesModule ??= import(NAMES_URL) as Promise<NamesModule>;
  return namesModule;
}

/**
 * The pre-split registration order plus the commands later specs add, split
 * per lane (S-117). A spec that adds a command appends one line to its own
 * lane's file instead of editing this test.
 */
const EXPECTED_COMMANDS: readonly string[] = [
  ...CORE_COMMANDS,
  ...DATA_COMMANDS,
  ...SOURCES_COMMANDS,
  ...COURSE_COMMANDS,
  ...ADAPTIVE_COMMANDS,
];
const EXPECTED_TOOLS: readonly string[] = TOOLS;

interface RegisteredCommandLike {
  invocationName: string;
  sourceInfo?: { path?: string };
}

interface RegisteredToolLike {
  definition: { name: string };
  sourceInfo?: { path?: string };
}

interface SessionWithExtensionRunner {
  extensionRunner: {
    getRegisteredCommands(): RegisteredCommandLike[];
    getAllRegisteredTools(): RegisteredToolLike[];
  };
}

function sourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) files.push(...sourceFiles(path));
    else if (path.endsWith(".ts")) files.push(path);
  }
  return files;
}

function registrationsByModule(commands: Record<string, string>): Map<string, string[]> {
  const names = new Map<string, string[]>();
  const record = (name: string, file: string) => {
    const files = names.get(name) ?? [];
    files.push(file);
    names.set(name, files);
  };

  for (const file of sourceFiles(COMMANDS_DIR)) {
    if (file === join(COMMANDS_DIR, "names.ts")) continue;
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(/registerCommand\(\s*COMMANDS\.([A-Za-z0-9_]+)/g)) {
      const key = match[1];
      if (!key) continue;
      const name = commands[key];
      if (name) record(name, file);
    }
    for (const match of source.matchAll(/registerCommand\(\s*"([^"]+)"/g)) {
      const name = match[1];
      if (name) record(name, file);
    }
  }
  return names;
}

describe("S-54 extension modules", () => {
  it("index.ts registers no command, tool or hook directly", () => {
    const source = readFileSync(INDEX_FILE, "utf8");
    assert.doesNotMatch(source, /registerCommand\s*\(/, "index.ts composes; it does not register commands");
    assert.doesNotMatch(source, /registerTool\s*\(/, "index.ts composes; it does not register tools");
    assert.doesNotMatch(source, /\.on\s*\(/, "index.ts composes; it does not register hooks");
  });

  it("every registered command has its own module under commands/", async () => {
    const { COMMANDS, LEARNING_OS_COMMANDS } = await loadNames();
    const registrations = registrationsByModule(COMMANDS);
    for (const name of LEARNING_OS_COMMANDS) {
      const files = registrations.get(name) ?? [];
      assert.ok(files.length > 0, `/${name} is registered by a module under commands/`);
    }
  });

  it("the expected registration lists contain no duplicate names", () => {
    for (const [kind, names] of [
      ["command", EXPECTED_COMMANDS],
      ["tool", EXPECTED_TOOLS],
    ] as const) {
      const seen = new Set<string>();
      for (const name of names) {
        assert.ok(!seen.has(name), `expected ${kind} list repeats ${name}`);
        seen.add(name);
      }
    }
  });

  it("the extension registers the same commands and tools in the same order as before the split", {
    skip: !RUNTIME,
  }, async () => {
    const { LEARNING_OS_COMMANDS } = await loadNames();
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s54-order-"));
    const { pi, ai } = await loadPiRuntime();
    const stub = await createStubModel({ pi, ai }, { dataDir });
    const opened = await openLearningOsSession(pi, stub, { dataDir });
    try {
      assert.deepEqual(opened.errors, []);
      const runner = (opened.session as unknown as SessionWithExtensionRunner).extensionRunner;
      const isLearningOs = (sourceInfo?: { path?: string }) =>
        sourceInfo?.path?.includes("extensions/learning-os") === true;

      assert.deepEqual(
        runner
          .getRegisteredCommands()
          .filter((command) => isLearningOs(command.sourceInfo))
          .map((command) => command.invocationName),
        EXPECTED_COMMANDS,
      );
      assert.deepEqual(
        runner
          .getAllRegisteredTools()
          .filter((tool) => isLearningOs(tool.sourceInfo))
          .map((tool) => tool.definition.name),
        EXPECTED_TOOLS,
      );
      assert.deepEqual([...LEARNING_OS_COMMANDS], EXPECTED_COMMANDS, "LEARNING_OS_COMMANDS keeps the same names");
    } finally {
      opened.session.dispose();
      stub.dispose();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
