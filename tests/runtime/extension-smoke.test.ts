/**
 * S-01 runtime smoke: the extension loads inside a real Pi session (through the
 * SDK) and the `tutor_turn` gate rejects a turn carrying two orders while
 * accepting a single-order turn.
 *
 * Skipped by default because it needs the Pi coding agent installed. Run with:
 *   LEARNING_OS_RUNTIME_TESTS=1 npm run test:runtime
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const RUNTIME = process.env["LEARNING_OS_RUNTIME_TESTS"] === "1";
const PI_PACKAGE = "@earendil-works/pi-coding-agent";
const extensionPath = fileURLToPath(new URL("../../extensions/learning-os/index.ts", import.meta.url));

type PiSdk = {
  createAgentSession(options: Record<string, unknown>): Promise<{
    session: SmokeSession;
    extensionsResult: { errors: unknown[]; warnings?: unknown[] };
  }>;
  DefaultResourceLoader: new (options: Record<string, unknown>) => { reload(): Promise<void> };
  SessionManager: { inMemory(): unknown };
  SettingsManager: { inMemory(): unknown };
  getAgentDir(): string;
};

type ToolResult = { content: Array<{ type: string; text?: string }>; details?: unknown };

type SmokeSession = {
  getActiveToolNames(): string[];
  getToolDefinition(name: string): { execute(...args: unknown[]): Promise<ToolResult> } | undefined;
  prompt(text: string): Promise<void>;
  dispose(): void;
};

/** Resolve Pi from the project first, then from the globally installed package. */
async function loadPi(): Promise<PiSdk> {
  try {
    return (await import(PI_PACKAGE)) as unknown as PiSdk;
  } catch {
    const globalRoot = execFileSync("npm", ["root", "--global"], { encoding: "utf8" }).trim();
    const entry = join(globalRoot, "@earendil-works", "pi-coding-agent", "dist", "index.js");
    return (await import(pathToFileURL(entry).href)) as unknown as PiSdk;
  }
}

async function openSession(): Promise<{ session: SmokeSession; errors: unknown[] }> {
  const pi = await loadPi();
  const settingsManager = pi.SettingsManager.inMemory();
  const loader = new pi.DefaultResourceLoader({
    cwd: process.cwd(),
    agentDir: pi.getAgentDir(),
    settingsManager,
    additionalExtensionPaths: [extensionPath],
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
  });
  await loader.reload();

  const { session, extensionsResult } = await pi.createAgentSession({
    cwd: process.cwd(),
    resourceLoader: loader,
    settingsManager,
    sessionManager: pi.SessionManager.inMemory(),
    tools: ["tutor_turn", "study_status"],
  });
  return { session, errors: extensionsResult.errors };
}

function textOf(result: ToolResult): string {
  return result.content.map((block) => block.text ?? "").join("\n");
}

const uiCtx = {
  hasUI: false,
  cwd: process.cwd(),
  ui: {
    setStatus: () => {},
    setWidget: () => {},
    notify: () => {},
  },
};

describe("S-01 extension smoke", () => {
  it("loads the extension and lists tutor_turn and study_status", { skip: !RUNTIME }, async () => {
    const { session, errors } = await openSession();
    try {
      assert.deepEqual(errors, []);
      const names = session.getActiveToolNames();
      assert.ok(names.includes("tutor_turn"), `active tools: ${names.join(", ")}`);
      assert.ok(names.includes("study_status"), `active tools: ${names.join(", ")}`);
    } finally {
      session.dispose();
    }
  });

  it("rejects a tutor_turn with two orders and accepts a single-order one", { skip: !RUNTIME }, async () => {
    const { session, errors } = await openSession();
    try {
      assert.deepEqual(errors, []);

      // Bind a target so the gate has a live exercise to validate against.
      await session.prompt("/study Smoke target --retention fluente");

      const tutorTurn = session.getToolDefinition("tutor_turn");
      assert.ok(tutorTurn, "tutor_turn is registered");

      const rejected = await tutorTurn.execute(
        "call-rejected",
        {
          phase: "Target",
          actionKind: "orient",
          instruction: "Leia o bloco e depois refaça a conta.",
          sourceVisibility: "visible",
          hintLevel: "none",
          diagnosis: null,
        },
        undefined,
        undefined,
        uiCtx,
      );
      assert.match(textOf(rejected), /^REJECTED/);

      const accepted = await tutorTurn.execute(
        "call-accepted",
        {
          phase: "Target",
          actionKind: "orient",
          instruction: "Leia o bloco.",
          sourceVisibility: "visible",
          hintLevel: "none",
          diagnosis: null,
        },
        undefined,
        undefined,
        uiCtx,
      );
      assert.match(textOf(accepted), /^ACCEPTED/);
    } finally {
      session.dispose();
    }
  });
});
