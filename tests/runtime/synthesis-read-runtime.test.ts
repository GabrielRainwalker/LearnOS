/**
 * S-90 runtime — reading an approved synthesis.
 *
 * `synthesis_read` serves the latest approved version while the source is
 * visible; it is vetoed by the same `tool_call` rule as `source_read`, its
 * result carries `learningOsHidden: { kind: "source" }` so the `context` hook
 * drops it when the source closes, and every read records the exposed version
 * in the learner store. `/synthesis <targetId>` shows the same text to the
 * learner and is refused while the source is closed.
 *
 * The tool tests drive the real Pi runtime, so they are skipped unless Pi is
 * installed (LEARNING_OS_RUNTIME_TESTS=1 npm run test:runtime). The command
 * refusal test uses a small fake runtime, as the S-89 runtime test does.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { Harness } from "../../src/core/controller.ts";
import type { Target } from "../../src/core/types.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import type { ProfilePaths } from "../../src/state/profiles.ts";
import {
  createStubModel,
  loadPiRuntime,
  openLearningOsSession,
  type RuntimeSession,
  runAndSettle,
  type StubModel,
  type StubStep,
} from "./stub-model.ts";

const RUNTIME = process.env["LEARNING_OS_RUNTIME_TESTS"] === "1";
const SOURCE_ID = "manual-synthesis";
const TARGET_ID = "synthesis-bragg-90";
const V1_TEXT = "O espaçamento interplanar cúbico depende de h, k, l e a.";
const V2_TEXT = "Uma segunda redação aprovada da mesma síntese.";
const ORIENT: StubStep = {
  kind: "text",
  text: "Qual é a pergunta condutora e qual bloco ler primeiro?",
};

interface ToolResultLike {
  role?: string;
  toolName?: string;
  content?: Array<{ type: string; text?: string }>;
  details?: unknown;
  isError?: boolean;
}

interface SynthesisDetails {
  learningOsSource?: boolean;
  learningOsHidden?: { kind: string };
  synthesisId?: string;
  version?: number;
}

interface ToolLike {
  execute(
    id: string,
    params: Record<string, unknown>,
    signal: undefined,
    onUpdate: undefined,
    ctx: unknown,
  ): Promise<ToolResultLike>;
}

interface StudyStatusView {
  synthesis?: { synthesisId: string; version: number } | null;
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

function target(): Target {
  return {
    targetId: TARGET_ID,
    statement: "Relacionar a Lei de Bragg com o espaçamento entre planos e o ângulo de difração.",
    domainId: crystallographyPack.id,
    domainVersion: crystallographyPack.version,
    retention: "consultar",
    requiredSlots: ["closed_production"],
    hiddenCues: [],
    publicParameters: { material: "Cu", wavelength_nm: 0.1542 },
    sourceIds: [SOURCE_ID],
  };
}

function writeOverlay(dataDir: string): void {
  const catalogDir = join(dataDir, "catalog");
  mkdirSync(catalogDir, { recursive: true });
  writeFileSync(
    join(catalogDir, "overlay.json"),
    JSON.stringify({
      packId: crystallographyPack.id,
      version: crystallographyPack.version,
      targets: [target()],
      courses: [],
    }),
  );
}

function evidenceStore(dataDir: string): SqliteEvidenceStore {
  return new SqliteEvidenceStore(join(dataDir, "evidence.sqlite"));
}

function seedSources(store: SqliteEvidenceStore): void {
  store.addSource({
    sourceId: SOURCE_ID,
    hash: "sha256:synthesis-manual",
    role: "primary",
    authority: 1,
    lineage: "independent",
    title: "Manual de XRD",
    pages: 2,
  });
  store.addBlocks(SOURCE_ID, [
    {
      blockId: "p1-1",
      locator: "p. 1, §1",
      verbatim: "VERBATIM-SECRETO-S90-1: rede cúbica e espaçamento interplanar.",
      extractionConfidence: "high",
    },
    {
      blockId: "p2-1",
      locator: "p. 2, §2",
      verbatim: "VERBATIM-SECRETO-S90-2: lei de Bragg.",
      extractionConfidence: "high",
    },
  ]);
}

interface SeededSynthesis {
  approved: { synthesisId: string; version: number };
  draft: { synthesisId: string; version: number };
}

/** Seeds one approved version and one later draft; the draft is never readable. */
function seedSynthesis(dataDir: string): SeededSynthesis {
  writeOverlay(dataDir);
  const store = evidenceStore(dataDir);
  try {
    seedSources(store);
    const first = store.addSynthesisDraft({
      targetId: TARGET_ID,
      helperModel: "stub/synthesize",
      statements: [
        {
          claimId: "claim-v1",
          text: V1_TEXT,
          evidence: [{ sourceId: SOURCE_ID, blockId: "p1-1", relation: "supports" }],
        },
      ],
    });
    const approved = store.decideSynthesis(first.synthesisId, "approved");
    const draft = store.addSynthesisDraft({
      targetId: TARGET_ID,
      helperModel: "stub/synthesize",
      statements: [
        {
          claimId: "claim-v2",
          text: V2_TEXT,
          evidence: [{ sourceId: SOURCE_ID, blockId: "p2-1", relation: "supports" }],
        },
      ],
    });
    return {
      approved: { synthesisId: approved.synthesisId, version: approved.version },
      draft: { synthesisId: draft.synthesisId, version: draft.version },
    };
  } finally {
    store.close();
  }
}

function approve(dataDir: string, synthesisId: string): void {
  const store = evidenceStore(dataDir);
  try {
    store.decideSynthesis(synthesisId, "approved");
  } finally {
    store.close();
  }
}

async function study(
  dataDir: string,
  responses: StubStep[] = [ORIENT],
): Promise<{ session: RuntimeSession; model: StubModel; dispose(): void }> {
  const { pi, ai } = await loadPiRuntime();
  const model = await createStubModel({ pi, ai }, { dataDir, responses });
  const opened = await openLearningOsSession(pi, model, {
    dataDir,
    tools: ["tutor_turn", "study_status", "source_read", "synthesis_read"],
  });
  assert.deepEqual(opened.errors, []);
  await runAndSettle(opened.session, () => opened.session.prompt(`/study ${TARGET_ID}`));
  return {
    session: opened.session,
    model,
    dispose(): void {
      opened.session.dispose();
      model.dispose();
    },
  };
}

function tool(session: RuntimeSession, name: string): ToolLike {
  const registered = (
    session as unknown as {
      getToolDefinition(name: string): ToolLike | undefined;
    }
  ).getToolDefinition(name);
  assert.ok(registered, `${name} is registered`);
  return registered;
}

function textOf(result: ToolResultLike): string {
  return (result.content ?? []).map((block) => block.text ?? "").join("\n");
}

function toolResults(session: RuntimeSession, name: string): ToolResultLike[] {
  return (session.messages as ToolResultLike[]).filter(
    (message) => message.role === "toolResult" && message.toolName === name,
  );
}

function sessionState(dataDir: string): { sessionId: string; sourceVisibility: string } {
  const store = new SqliteLearnerStore(join(dataDir, "learner.sqlite"));
  try {
    const persisted = store.listSessions();
    assert.equal(persisted.length, 1);
    const sessionId = persisted[0]?.sessionId;
    assert.ok(sessionId);
    const state = store.load(sessionId);
    assert.ok(state);
    return { sessionId, sourceVisibility: state.sourceVisibility };
  } finally {
    store.close();
  }
}

interface ContextMessage {
  role: string;
  toolName?: string;
  content?: Array<{ type: string; text: string }>;
  details?: unknown;
}

type ContextResult = { messages: readonly ContextMessage[] } | undefined;
type HookHandler = (event: { messages: readonly ContextMessage[] }, ctx: unknown) => ContextResult;

/** A tool result tagged exactly like `synthesis_read` tags its own output. */
function synthesisBlock(details: unknown): ContextMessage {
  return {
    role: "toolResult",
    toolName: "synthesis_read",
    content: [{ type: "text", text: V1_TEXT }],
    details,
  };
}

const learnerMessage: ContextMessage = { role: "user", content: [{ type: "text", text: "Qual é a síntese?" }] };

/** The real `context` hook, with the source open or closed. */
async function contextAfter(details: unknown, closed: boolean): Promise<readonly ContextMessage[]> {
  const learner = new SqliteLearnerStore(":memory:");
  try {
    const bound = target();
    const harness = Harness.begin(crystallographyPack, learner, "s90-context", bound);
    if (closed) harness.closeSource();
    const handlers = new Map<string, HookHandler>();
    const rt = {
      pi: {
        on(event: string, handler: HookHandler) {
          handlers.set(event, handler);
        },
      },
      paths: { figuresDir: join(tmpdir(), "learning-os-s90-figures") },
      store: learner,
      session: { harness, target: bound },
      refreshUi: () => {},
      exploring: null,
    };
    const url = new URL("../../extensions/learning-os/hooks.ts", import.meta.url).href;
    const hooks = (await import(url)) as { register(runtime: unknown): void };
    hooks.register(rt);
    const handler = handlers.get("context");
    assert.ok(handler, "the extension registered a context hook");
    const result = await handler({ messages: [learnerMessage, synthesisBlock(details)] }, undefined);
    // The hook returns `undefined` when nothing is dropped (source visible).
    return result?.messages ?? [learnerMessage, synthesisBlock(details)];
  } finally {
    learner.close();
  }
}

// ---- `/synthesis` without the Pi runtime ----------------------------------

interface CommandDefinition {
  description?: string;
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

interface CommandPaths extends ProfilePaths {
  dataDir: string;
  profileLocked: boolean;
}

interface CommandRuntime {
  pi: { registerCommand(name: string, definition: CommandDefinition): void };
  paths: CommandPaths;
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: { harness: Harness; target: Target } | null;
  refreshUi(): void;
}

interface CapturedUi {
  ctx: unknown;
  notifications: string[];
}

function pathsOf(dir: string): CommandPaths {
  return {
    dataDir: dir,
    dir,
    profile: "default",
    profileLocked: true,
    learnerDb: join(dir, "learner.sqlite"),
    evidenceDb: join(dir, "evidence.sqlite"),
    sourcesDir: join(dir, "sources"),
    figuresDir: join(dir, "figures"),
    notesDir: join(dir, "notes"),
    backupsDir: join(dir, "backups"),
    catalogDir: join(dir, "catalog"),
  };
}

function openCommandRuntime(dir: string, hidden: boolean): CommandRuntime {
  const evidence = evidenceStore(dir);
  seedSources(evidence);
  const first = evidence.addSynthesisDraft({
    targetId: TARGET_ID,
    helperModel: "stub/synthesize",
    statements: [
      {
        claimId: "claim-command-v1",
        text: V1_TEXT,
        evidence: [{ sourceId: SOURCE_ID, blockId: "p1-1", relation: "supports" }],
      },
    ],
  });
  evidence.decideSynthesis(first.synthesisId, "approved");

  const store = new SqliteLearnerStore(join(dir, "learner.sqlite"));
  const bound = target();
  const harness = Harness.begin(crystallographyPack, store, "s90-command", bound);
  if (hidden) harness.closeSource();
  return {
    pi: { registerCommand: () => {} },
    paths: pathsOf(dir),
    store,
    evidence,
    session: { harness, target: bound },
    refreshUi: () => {},
  };
}

async function synthesisCommand(rt: CommandRuntime): Promise<CommandDefinition> {
  let registered: CommandDefinition | undefined;
  rt.pi.registerCommand = (name, definition) => {
    if (name === "synthesis") registered = definition;
  };
  const url = new URL("../../extensions/learning-os/commands/sources/synthesis.ts", import.meta.url).href;
  const module = (await import(url)) as { register(runtime: unknown): void };
  module.register(rt);
  assert.ok(registered, "the synthesis command was registered");
  return registered;
}

function captureUi(): CapturedUi {
  const notifications: string[] = [];
  return {
    notifications,
    ctx: {
      ui: {
        notify: (message: string) => {
          notifications.push(message);
        },
      },
    },
  };
}

describe("S-90 runtime — reading an approved synthesis", () => {
  it("synthesis_read returns the latest approved version only, never a draft", { skip: !RUNTIME }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s90-latest-"));
    try {
      const seeded = seedSynthesis(dataDir);
      const opened = await study(dataDir);
      try {
        const status = await tool(opened.session, "study_status").execute(
          "call-status",
          {},
          undefined,
          undefined,
          uiCtx,
        );
        assert.deepEqual((status.details as StudyStatusView).synthesis, seeded.approved);

        const first = await tool(opened.session, "synthesis_read").execute(
          "call-read-v1",
          {},
          undefined,
          undefined,
          uiCtx,
        );
        const text = textOf(first);
        assert.ok(text.includes(V1_TEXT), "the approved statement is served");
        assert.ok(!text.includes(V2_TEXT), "a draft is never readable");
        assert.ok(text.includes("single_source"), "each statement carries its support status");
        assert.ok(text.includes(`${SOURCE_ID} p. 1, §1`), "each statement carries its locators");
        assert.ok(!text.includes("VERBATIM-SECRETO"), "the synthesis never carries block text");

        const details = first.details as SynthesisDetails;
        assert.equal(details.learningOsSource, true);
        assert.deepEqual(details.learningOsHidden, { kind: "source" });
        assert.equal(details.synthesisId, seeded.approved.synthesisId);
        assert.equal(details.version, seeded.approved.version);

        approve(dataDir, seeded.draft.synthesisId);
        const second = await tool(opened.session, "synthesis_read").execute(
          "call-read-v2",
          {},
          undefined,
          undefined,
          uiCtx,
        );
        const latest = textOf(second);
        assert.ok(latest.includes(V2_TEXT), "once approved, the newer version is served");
        assert.ok(!latest.includes(V1_TEXT), "the earlier version is not served");
        assert.equal((second.details as SynthesisDetails).version, seeded.draft.version);
      } finally {
        opened.dispose();
      }
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("synthesis_read is blocked and its output leaves the context when the source closes", {
    skip: !RUNTIME,
  }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s90-hidden-"));
    try {
      seedSynthesis(dataDir);
      const opened = await study(dataDir);
      try {
        const visible = await tool(opened.session, "synthesis_read").execute(
          "call-visible",
          {},
          undefined,
          undefined,
          uiCtx,
        );
        assert.ok(textOf(visible).includes(V1_TEXT));
        const details = visible.details;

        await opened.session.prompt("/close");
        assert.equal(sessionState(dataDir).sourceVisibility, "hidden");

        // The tool's own gate refuses even when the `tool_call` hook is bypassed.
        const direct = await tool(opened.session, "synthesis_read").execute(
          "call-direct",
          {},
          undefined,
          undefined,
          uiCtx,
        );
        assert.match(textOf(direct), /BLOCKED/);
        assert.match(textOf(direct), /source is closed/i);

        // The hook vetoes the model's call before the tool runs.
        opened.model.setResponses([
          { kind: "toolCall", name: "synthesis_read", arguments: {} },
          { kind: "text", text: "Fim." },
        ]);
        await runAndSettle(opened.session, () => opened.session.prompt("sem números"));
        const results = toolResults(opened.session, "synthesis_read");
        const refused = results.at(-1);
        assert.ok(refused, "the scripted call produced a tool result");
        assert.equal(refused.isError, true, "synthesis_read was refused, not executed");
        assert.match(textOf(refused), /source is closed/i);
        assert.match(textOf(refused), /synthesis_read/);

        assert.deepEqual(await contextAfter(details, false), [learnerMessage, synthesisBlock(details)], "visible");
        assert.deepEqual(await contextAfter(details, true), [learnerMessage], "the read leaves the context");
      } finally {
        opened.dispose();
      }
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("/synthesis is refused while the source is closed", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s90-command-"));
    const rt = openCommandRuntime(dataDir, true);
    try {
      const ui = captureUi();
      const command = await synthesisCommand(rt);
      await command.handler(TARGET_ID, ui.ctx);

      const message = ui.notifications.at(-1) ?? "";
      assert.match(message, /fonte está fechada/i);
      assert.ok(!message.includes(V1_TEXT), "no synthesis text is shown while the source is closed");
      assert.deepEqual(rt.store.synthesisExposures("s90-command"), [], "a refused read records nothing");
    } finally {
      rt.store.close();
      rt.evidence.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("each read records the exposed version for the session", { skip: !RUNTIME }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s90-record-"));
    try {
      const seeded = seedSynthesis(dataDir);
      const opened = await study(dataDir);
      try {
        const { sessionId } = sessionState(dataDir);

        await tool(opened.session, "synthesis_read").execute("call-tool-1", {}, undefined, undefined, uiCtx);
        await opened.session.prompt(`/synthesis ${TARGET_ID}`);

        let rows = readExposures(dataDir, sessionId);
        assert.deepEqual(
          rows.map((row) => [row.version, row.via]),
          [
            [seeded.approved.version, "tool"],
            [seeded.approved.version, "command"],
          ],
          "both the tool and the command append one row",
        );
        assert.equal(rows[0]?.synthesisId, seeded.approved.synthesisId);

        approve(dataDir, seeded.draft.synthesisId);
        await tool(opened.session, "synthesis_read").execute("call-tool-2", {}, undefined, undefined, uiCtx);

        rows = readExposures(dataDir, sessionId);
        assert.deepEqual(
          rows.map((row) => row.version),
          [seeded.approved.version, seeded.approved.version, seeded.draft.version],
          "a later version is a new row; it never rewrites what the session already saw",
        );
        assert.equal(rows[0]?.synthesisId, seeded.approved.synthesisId, "the first row still names v1");
        assert.equal(rows[2]?.synthesisId, seeded.draft.synthesisId);
      } finally {
        opened.dispose();
      }
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

function readExposures(
  dataDir: string,
  sessionId: string,
): Array<{ synthesisId: string; version: number; via: string }> {
  const store = new SqliteLearnerStore(join(dataDir, "learner.sqlite"));
  try {
    return store.synthesisExposures(sessionId);
  } finally {
    store.close();
  }
}
