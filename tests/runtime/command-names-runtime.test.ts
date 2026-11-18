/**
 * S-35 — no Learning_OS slash command may shadow a Pi built-in one.
 *
 * `/resume` used to be registered by the extension while Pi 1.5.2 also ships a
 * built-in `/resume` (the session picker). Inside the interactive TUI the learner
 * could get Pi's picker instead of the exercise resume, and the SDK runtime tests
 * never saw it because `session.prompt()` dispatches extension commands first.
 *
 * Skipped by default because it needs the Pi coding agent installed. Run with:
 *   LEARNING_OS_RUNTIME_TESTS=1 npm run test:runtime
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import type { ExerciseState, HintLevel, Phase } from "../../src/core/types.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { createStubModel, loadPiRuntime, openLearningOsSession, runAndSettle, type StubStep } from "./stub-model.ts";

const RUNTIME = process.env["LEARNING_OS_RUNTIME_TESTS"] === "1";
const PI_PACKAGE = "@earendil-works/pi-coding-agent";
const FIXTURE = new URL("../fixtures/pi-builtin-commands.json", import.meta.url);

interface BuiltinCommandsFixture {
  piVersion: string;
  commands: string[];
}

interface RegisteredCommandLike {
  invocationName: string;
  sourceInfo?: { path?: string };
}

interface SessionWithCommands {
  extensionRunner: { getRegisteredCommands(): RegisteredCommandLike[] };
}

const ORIENT: StubStep = {
  kind: "text",
  text: "Qual é a pergunta condutora e qual bloco ler primeiro?",
};

const uiCtx = {
  hasUI: false,
  cwd: process.cwd(),
  ui: {
    setStatus: () => {},
    setWidget: () => {},
    notify: () => {},
  },
};

interface StudyStatusView {
  target: string;
  phase: Phase;
  hintLevel: HintLevel;
  sourceVisibility: string;
  slotsFilled: string[];
}

interface StudyStatusTool {
  execute(
    id: string,
    params: Record<string, unknown>,
    signal: undefined,
    onUpdate: undefined,
    ctx: unknown,
  ): Promise<{ content: Array<{ type: string; text?: string }>; details?: StudyStatusView }>;
}

function readFixture(): BuiltinCommandsFixture {
  return JSON.parse(readFileSync(FIXTURE, "utf8")) as BuiltinCommandsFixture;
}

/** Resolve Pi from the project first, then from the globally installed package. */
function resolvePiEntry(): string {
  try {
    return fileURLToPath(import.meta.resolve(PI_PACKAGE));
  } catch {
    const globalRoot = execFileSync("npm", ["root", "--global"], { encoding: "utf8" }).trim();
    return join(globalRoot, "@earendil-works", "pi-coding-agent", "dist", "index.js");
  }
}

let extensionCommandNames: Promise<readonly string[]> | undefined;

/**
 * The extension's exported `LEARNING_OS_COMMANDS`. Pi resolves `typebox` as a
 * virtual module for extensions; plain Node cannot, so the test redirects that
 * one specifier to Pi's own copy before importing the extension file.
 */
function learningOsCommandNames(piEntry: string): Promise<readonly string[]> {
  extensionCommandNames ??= (async () => {
    const typeboxEntry = join(dirname(piEntry), "..", "node_modules", "typebox", "build", "index.mjs");
    registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier === "typebox") {
          return { url: pathToFileURL(typeboxEntry).href, shortCircuit: true };
        }
        return nextResolve(specifier, context);
      },
    });
    const url = new URL("../../extensions/learning-os/index.ts", import.meta.url).href;
    const module = (await import(url)) as { LEARNING_OS_COMMANDS: readonly string[] };
    return module.LEARNING_OS_COMMANDS;
  })();
  return extensionCommandNames;
}

/**
 * The built-in slash commands of the installed Pi, read from the package's
 * `BUILTIN_SLASH_COMMANDS` export. The package entry does not re-export it, so
 * the internal module is imported next to the resolved entry; `undefined` means
 * the layout changed and the pinned fixture is the only reference left.
 */
async function liveBuiltinCommands(piEntry: string): Promise<string[] | undefined> {
  try {
    const modulePath = new URL("core/slash-commands.js", pathToFileURL(piEntry));
    const module = (await import(modulePath.href)) as {
      BUILTIN_SLASH_COMMANDS?: ReadonlyArray<{ name: string }>;
    };
    const commands = module.BUILTIN_SLASH_COMMANDS;
    if (!Array.isArray(commands)) return undefined;
    return commands.map((command) => command.name);
  } catch {
    return undefined;
  }
}

function registeredCommandNames(session: { session: unknown }): RegisteredCommandLike[] {
  const withCommands = session.session as SessionWithCommands;
  return withCommands.extensionRunner.getRegisteredCommands();
}

function readState(dataDir: string): { sessionId: string; state: ExerciseState } {
  const store = new SqliteLearnerStore(join(dataDir, "learner.sqlite"));
  try {
    const persisted = store.listSessions();
    assert.equal(persisted.length, 1, "the extension persisted exactly one session");
    const sessionId = persisted[0]?.sessionId;
    assert.ok(sessionId, "the persisted session has an id");
    const state = store.load(sessionId);
    assert.ok(state, "the persisted session loads");
    return { sessionId, state };
  } finally {
    store.close();
  }
}

describe("S-35 command names — never shadow Pi built-ins", () => {
  it("no Learning_OS command name is a Pi built-in slash command", { skip: !RUNTIME }, async () => {
    const fixture = readFixture();
    const { pi, ai } = await loadPiRuntime();
    const version = (pi as unknown as { VERSION?: string }).VERSION;
    assert.equal(version, fixture.piVersion, "the installed Pi version matches the pinned fixture (upgrade → refresh)");

    const piEntry = resolvePiEntry();
    const commandNames = await learningOsCommandNames(piEntry);
    const live = await liveBuiltinCommands(piEntry);
    if (live) {
      assert.deepEqual(fixture.commands, live, "the pinned fixture still equals Pi's built-in command list");
    }
    const builtins = live ?? fixture.commands;
    const collisions = commandNames.filter((name) => builtins.includes(name));
    assert.deepEqual(collisions, [], `command names collide with Pi built-ins: ${collisions.join(", ")}`);

    // Built-in extensions (mcp, llama, …) register commands too, and they are
    // built-ins for the learner even though they are not in the core list.
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s35-builtins-"));
    const stub = await createStubModel({ pi, ai }, { dataDir });
    const opened = await openLearningOsSession(pi, stub, { dataDir });
    try {
      assert.deepEqual(opened.errors, []);
      const builtinExtensionNames = registeredCommandNames(opened)
        .filter((command) => command.sourceInfo?.path?.startsWith("builtin:"))
        .map((command) => command.invocationName);
      const extensionCollisions = commandNames.filter((name) => builtinExtensionNames.includes(name));
      assert.deepEqual(
        extensionCollisions,
        [],
        `command names collide with built-in extension commands: ${extensionCollisions.join(", ")}`,
      );
    } finally {
      opened.session.dispose();
      stub.dispose();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("every name in LEARNING_OS_COMMANDS is registered in the running session", { skip: !RUNTIME }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s35-registered-"));
    const { pi, ai } = await loadPiRuntime();
    const commandNames = await learningOsCommandNames(resolvePiEntry());
    const stub = await createStubModel({ pi, ai }, { dataDir });
    const opened = await openLearningOsSession(pi, stub, { dataDir });
    try {
      assert.deepEqual(opened.errors, []);
      const registered = new Set(registeredCommandNames(opened).map((command) => command.invocationName));
      for (const name of commandNames) {
        assert.ok(registered.has(name), `/${name} is registered in the running session`);
      }
    } finally {
      opened.session.dispose();
      stub.dispose();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("study-resume reattaches the exercise after a restart", { skip: !RUNTIME }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s35-resume-"));
    const { pi, ai } = await loadPiRuntime();
    const first = await createStubModel({ pi, ai }, { dataDir, responses: [ORIENT] });
    const firstSession = await openLearningOsSession(pi, first, { dataDir });
    let before: ExerciseState | undefined;
    try {
      assert.deepEqual(firstSession.errors, []);
      await runAndSettle(firstSession.session, () => firstSession.session.prompt("/study ponder-bragg-2theta"));
      await firstSession.session.prompt("/close");
      before = readState(dataDir).state;
      assert.equal(before.phase, "ClosedAttempt");
      assert.equal(before.sourceVisibility, "hidden");
    } finally {
      firstSession.session.dispose();
      first.dispose();
    }
    assert.ok(before, "the first run recorded its exercise");

    // A fresh runtime and session, as after a Pi restart: only SQLite survived.
    const second = await createStubModel({ pi, ai }, { dataDir });
    const secondSession = await openLearningOsSession(pi, second, { dataDir });
    try {
      assert.deepEqual(secondSession.errors, []);
      await secondSession.session.prompt("/study-resume");

      const tool = (
        secondSession.session as unknown as {
          getToolDefinition(name: string): StudyStatusTool | undefined;
        }
      ).getToolDefinition("study_status");
      assert.ok(tool, "study_status is registered after the restart");
      const result = await tool.execute("call-status", {}, undefined, undefined, uiCtx);
      const view = result.details;
      assert.ok(view, "study_status returns the structured state");

      assert.equal(view.phase, before.phase, "/study-resume restores the phase");
      assert.equal(view.sourceVisibility, before.sourceVisibility, "/study-resume restores source visibility");
      assert.equal(view.hintLevel, before.hintLevel, "/study-resume restores the hint in force");
      assert.equal(view.target, before.target.statement, "/study-resume restores the target");
      assert.deepEqual(
        view.slotsFilled,
        before.slots.map((slot) => slot.slot),
        "/study-resume restores the filled slots",
      );
    } finally {
      secondSession.session.dispose();
      second.dispose();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
