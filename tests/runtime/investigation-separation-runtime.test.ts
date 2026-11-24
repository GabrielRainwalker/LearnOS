/**
 * S-107 runtime — the predicted solution never reaches the evaluating turn.
 *
 * The Pi host is the small fake used by the other runtime tests; the harness,
 * the SQLite store, the `context` hook, the investigation command and the
 * `investigation_note` tool are real. `typebox` is normally provided by Pi at
 * load time, so the test maps it to a tiny shim before importing the tools.
 *
 * The session is faked with the two views Pi gives an extension: the entries a
 * command reads (`sessionManager.getEntries`) and the messages the `context`
 * hook filters. A tool result is stored in both, exactly as Pi stores it.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import type { SqliteLearnerStore } from "../../src/state/learner-store.ts";

// Pi resolves `typebox` for extensions; plain Node cannot. The tools only build
// schema objects the fake host stores, so the shim needs no validation.
const TYPEBOX_SHIM = `
export const Type = {
  Object: (properties, options) => ({ type: "object", properties, ...options }),
  String: (options) => ({ type: "string", ...options }),
  Optional: (schema) => ({ ...schema, optional: true }),
  Union: (schemas) => ({ anyOf: schemas }),
  Literal: (value) => ({ const: value }),
  Null: () => ({ type: "null" }),
  Boolean: (options) => ({ type: "boolean", ...options }),
};
`;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "typebox") {
      return { url: `data:text/javascript,${encodeURIComponent(TYPEBOX_SHIM)}`, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const PREDICTION = "2d senθ = nλ; com d = a/√(h²+k²+l²), o pico (111) cai em 2θ = 43,36°.";

interface Paths {
  dataDir: string;
  profile: string;
  dir: string;
  learnerDb: string;
  evidenceDb: string;
  sourcesDir: string;
  figuresDir: string;
  notesDir: string;
  backupsDir: string;
  catalogDir: string;
  profileLocked: boolean;
}

interface ToolResult {
  content: Array<{ type: string; text?: string }>;
  details?: unknown;
}

interface CommandDefinition {
  description?: string;
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

interface ToolDefinition {
  name: string;
  execute(
    id: string,
    params: Record<string, unknown>,
    signal: unknown,
    onUpdate: unknown,
    ctx: unknown,
  ): Promise<ToolResult>;
}

type HookHandler = (event: unknown, ctx: unknown) => Promise<unknown> | unknown;

interface FakeRuntime {
  pi: {
    registerCommand(name: string, definition: CommandDefinition): void;
    registerTool(definition: ToolDefinition): void;
    on(event: string, handler: HookHandler): void;
    sendUserMessage(text: string): void;
  };
  paths: Paths;
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: null;
  exploring: null;
  refreshUi(ctx: unknown): void;
}

interface StoresModule {
  resolveDataPaths(env: Record<string, string | undefined>): Paths;
  openStores(paths: Paths): { store: SqliteLearnerStore; evidence: SqliteEvidenceStore };
}

interface AdaptiveModule {
  registerAdaptiveCommands(rt: FakeRuntime): void;
}

interface RegisterModule {
  register(rt: FakeRuntime): void;
}

interface ContextMessage {
  role: string;
  toolName?: string;
  content?: Array<{ type: string; text?: string }>;
  details?: unknown;
}

interface SessionEntry {
  type: "message";
  message: {
    role: "toolResult";
    toolName: string;
    content: Array<{ type: string; text?: string }>;
    details?: unknown;
  };
}

interface CapturedContext {
  hasUI: boolean;
  cwd: string;
  ui: {
    setStatus: () => void;
    setWidget: () => void;
    notify: (message: string) => void;
  };
  sessionManager: { getEntries: () => readonly SessionEntry[] };
}

interface Session {
  entries: SessionEntry[];
  messages: ContextMessage[];
  ui: CapturedContext;
  notifications: string[];
}

interface RuntimeContext {
  rt: FakeRuntime;
  commands: Map<string, CommandDefinition>;
  tools: Map<string, ToolDefinition>;
  handlers: Map<string, HookHandler[]>;
  session: Session;
}

async function loadModule<T>(path: string): Promise<T> {
  const url = new URL(`../../extensions/learning-os/${path}`, import.meta.url).href;
  return (await import(url)) as T;
}

function captureUi(entries: SessionEntry[]): { ctx: CapturedContext; notifications: string[] } {
  const notifications: string[] = [];
  return {
    notifications,
    ctx: {
      hasUI: false,
      cwd: process.cwd(),
      ui: {
        setStatus: () => {},
        setWidget: () => {},
        notify: (message: string) => {
          notifications.push(message);
        },
      },
      sessionManager: { getEntries: () => entries },
    },
  };
}

async function withRuntime(run: (context: RuntimeContext) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learnos-investigation-separation-"));
  const stores = await loadModule<StoresModule>("stores.ts");
  const paths = stores.resolveDataPaths({
    LEARNING_OS_DATA_DIR: dir,
    LEARNING_OS_PROFILE_DIR: dir,
  });
  const handles = stores.openStores(paths);

  const commands = new Map<string, CommandDefinition>();
  const tools = new Map<string, ToolDefinition>();
  const handlers = new Map<string, HookHandler[]>();
  const rt: FakeRuntime = {
    pi: {
      registerCommand(name, definition) {
        commands.set(name, definition);
      },
      registerTool(definition) {
        tools.set(definition.name, definition);
      },
      on(event, handler) {
        const list = handlers.get(event) ?? [];
        list.push(handler);
        handlers.set(event, list);
      },
      sendUserMessage: () => {},
    },
    paths,
    store: handles.store,
    evidence: handles.evidence,
    session: null,
    exploring: null,
    refreshUi: () => {},
  };

  const entries: SessionEntry[] = [];
  const captured = captureUi(entries);
  const session: Session = { entries, messages: [], ui: captured.ctx, notifications: captured.notifications };

  (await loadModule<AdaptiveModule>("commands/adaptive/index.ts")).registerAdaptiveCommands(rt);
  (await loadModule<RegisterModule>("tools/tutor-turn.ts")).register(rt);
  (await loadModule<RegisterModule>("tools/investigation-note.ts")).register(rt);
  (await loadModule<RegisterModule>("hooks.ts")).register(rt);

  try {
    await run({ rt, commands, tools, handlers, session });
  } finally {
    handles.store.close();
    handles.evidence.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

function command(commands: Map<string, CommandDefinition>, name: string): CommandDefinition {
  const definition = commands.get(name);
  assert.ok(definition, `/${name} is registered`);
  return definition;
}

function tool(tools: Map<string, ToolDefinition>, name: string): ToolDefinition {
  const definition = tools.get(name);
  assert.ok(definition, `${name} is registered`);
  return definition;
}

function textOf(result: ToolResult): string {
  return result.content.map((part) => part.text ?? "").join("\n");
}

function detailsOf(result: ToolResult): Record<string, unknown> {
  return (result.details ?? {}) as Record<string, unknown>;
}

/** Runs every `input` handler, as Pi does in registration order. */
async function submit(session: Session, handlers: Map<string, HookHandler[]>, text: string): Promise<void> {
  for (const handler of handlers.get("input") ?? []) await handler({ text }, session.ui);
}

/** Stores a tool result in both views of the fake session, as Pi does. */
function storeResult(session: Session, toolName: string, result: ToolResult): void {
  session.messages.push({ role: "toolResult", toolName, content: result.content, details: result.details });
  session.entries.push({
    type: "message",
    message: { role: "toolResult", toolName, content: result.content, details: result.details },
  });
}

/** The real `context` hook, filtering the messages of the fake session. */
async function modelContext(
  handlers: Map<string, HookHandler[]>,
  session: Session,
): Promise<readonly ContextMessage[]> {
  const list = handlers.get("context") ?? [];
  assert.equal(list.length, 1, "the extension registers one 'context' hook");
  const handler = list[0] as HookHandler;
  const result = (await handler({ messages: session.messages }, session.ui)) as
    | { messages: readonly ContextMessage[] }
    | undefined;
  return result?.messages ?? session.messages;
}

describe("S-107 runtime — the prediction never reaches the evaluating turn", () => {
  it("the model context of the evaluating turn contains no expected_solution block", async () => {
    await withRuntime(async ({ rt, commands, tools, handlers, session }) => {
      const learner = "Pela Lei de Bragg, 2d senθ = nλ.";
      await command(commands, "investigate").handler("Como medir o espaçamento d?", session.ui);
      await submit(session, handlers, learner);

      const turn = tool(tools, "tutor_turn");
      await turn.execute(
        "critique",
        {
          phase: "critique",
          actionKind: "critique",
          instruction: "Sua conta não mostra o fator n.",
          sourceVisibility: "hidden",
          hintLevel: "none",
          diagnosis: null,
        },
        undefined,
        undefined,
        session.ui,
      );
      await turn.execute(
        "request-revision",
        {
          phase: "critique",
          actionKind: "request_revision",
          instruction: "Reescreva a relação mostrando o fator n.",
          sourceVisibility: "hidden",
          hintLevel: "none",
          diagnosis: null,
        },
        undefined,
        undefined,
        session.ui,
      );
      await submit(session, handlers, "Revisão: 2d senθ = nλ, com n inteiro.");

      // The tutor writes its prediction once, after the first solution.
      const note = await tool(tools, "investigation_note").execute(
        "note",
        { kind: "expected_solution", text: PREDICTION },
        undefined,
        undefined,
        session.ui,
      );
      assert.ok(textOf(note).includes(PREDICTION));
      assert.deepEqual(detailsOf(note)["learningOsHidden"], { kind: "expected_solution" });
      storeResult(session, "investigation_note", note);

      const learnerMessage: ContextMessage = { role: "user", content: [{ type: "text", text: "Avalie." }] };
      const statusBlock: ContextMessage = {
        role: "toolResult",
        toolName: "study_status",
        content: [{ type: "text", text: JSON.stringify({ investigation: "critique", study: "no active target" }) }],
        details: { investigation: "critique" },
      };
      session.messages.unshift(learnerMessage);
      storeResult(session, "study_status", {
        content: statusBlock.content ?? [],
        details: statusBlock.details,
      });

      // While the investigation is still in revision, the note is in context.
      const before = await modelContext(handlers, session);
      assert.ok(
        before.some((message) => JSON.stringify(message.content ?? "").includes(PREDICTION)),
        "before evaluation the prediction is still part of the context",
      );

      // The evaluation is recorded; the next model request is the evaluating turn.
      await turn.execute(
        "evaluate",
        {
          phase: "revision",
          actionKind: "evaluate",
          instruction: "Avaliação: a relação foi sustentada, com o fator n explícito.",
          sourceVisibility: "hidden",
          hintLevel: "none",
          diagnosis: null,
          investigationOutcome: "sustentada",
        },
        undefined,
        undefined,
        session.ui,
      );
      assert.equal(rt.store.activeInvestigation()?.phase, "evaluation");

      const after = await modelContext(handlers, session);
      assert.equal(
        after.some((message) => JSON.stringify(message.content ?? "").includes(PREDICTION)),
        false,
        "the prediction leaves the model context in the evaluation",
      );
      assert.ok(
        after.some((message) => message.toolName === "study_status"),
        "study_status still reaches the evaluating turn",
      );
      assert.equal(
        after.some((message) => JSON.stringify(message.details ?? "").includes(PREDICTION)),
        false,
        "no hidden detail carries the prediction either",
      );
    });
  });

  it("the prediction cannot be written before the first solution", async () => {
    await withRuntime(async ({ commands, tools, handlers, session }) => {
      await command(commands, "investigate").handler("Por que o céu é azul?", session.ui);

      const note = tool(tools, "investigation_note");
      const early = await note.execute(
        "note-too-early",
        { kind: "expected_solution", text: PREDICTION },
        undefined,
        undefined,
        session.ui,
      );
      assert.match(textOf(early), /REJECTED/);
      assert.match(textOf(early), /first solution/);
      assert.equal(detailsOf(early)["learningOsHidden"], undefined, "a refused note is not tagged hidden");

      await submit(session, handlers, "A luz espalha mais no azul por λ⁻⁴.");

      const first = await note.execute(
        "note",
        { kind: "expected_solution", text: PREDICTION },
        undefined,
        undefined,
        session.ui,
      );
      assert.match(textOf(first), /Predicted solution recorded/);
      assert.deepEqual(detailsOf(first)["learningOsHidden"], { kind: "expected_solution" });
      storeResult(session, "investigation_note", first);

      const second = await note.execute(
        "note-again",
        { kind: "expected_solution", text: "Outra previsão." },
        undefined,
        undefined,
        session.ui,
      );
      assert.match(textOf(second), /REJECTED/);
      assert.match(textOf(second), /already written/);
    });
  });

  it("after close the learner reads the prediction with /investigate prediction", async () => {
    await withRuntime(async ({ commands, tools, handlers, session }) => {
      const investigate = command(commands, "investigate");
      await investigate.handler("Como medir o espaçamento d?", session.ui);
      await submit(session, handlers, "Pela Lei de Bragg, 2d senθ = nλ.");

      const note = await tool(tools, "investigation_note").execute(
        "note",
        { kind: "expected_solution", text: PREDICTION },
        undefined,
        undefined,
        session.ui,
      );
      storeResult(session, "investigation_note", note);

      // While the investigation is open the prediction stays unreadable.
      await investigate.handler("prediction", session.ui);
      assert.equal(
        session.notifications.some((message) => message.includes(PREDICTION)),
        false,
        "the open investigation does not reveal the prediction",
      );

      await investigate.handler("close", session.ui);
      assert.equal(session.notifications.at(-1), "Learning_OS: investigação encerrada.");

      await investigate.handler("prediction", session.ui);
      const shown = session.notifications.at(-1) ?? "";
      assert.match(shown, /Previsão do tutor/);
      assert.ok(shown.includes(PREDICTION), "the learner reads the prediction verbatim after close");
    });
  });
});
