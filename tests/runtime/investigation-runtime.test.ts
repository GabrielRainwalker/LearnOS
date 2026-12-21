/**
 * S-106 runtime — the investigation session.
 *
 * The Pi host is the small fake used by the other runtime tests; the harness,
 * the SQLite store and the adaptive command are real. `typebox` is normally
 * provided by Pi at load time, so the test maps it to a tiny shim before
 * importing `tutor_turn`.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import { MIGRATIONS, openDatabase } from "../../src/state/db.ts";
import type { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

// Pi resolves `typebox` for extensions; plain Node cannot. The tool only builds
// a schema object the fake host stores, so the shim needs no validation.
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
  ): Promise<{ content: Array<{ type: string; text?: string }>; details?: Record<string, unknown> }>;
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

interface CapturedUi {
  ctx: unknown;
  notifications: string[];
}

async function loadModule<T>(path: string): Promise<T> {
  const url = new URL(`../../extensions/learning-os/${path}`, import.meta.url).href;
  return (await import(url)) as T;
}

function captureUi(): CapturedUi {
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
    },
  };
}

async function withRuntime(
  run: (context: {
    rt: FakeRuntime;
    commands: Map<string, CommandDefinition>;
    tools: Map<string, ToolDefinition>;
    handlers: Map<string, HookHandler[]>;
  }) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learnos-investigation-runtime-"));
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
    refreshUi: () => {},
  };

  (await loadModule<AdaptiveModule>("commands/adaptive/index.ts")).registerAdaptiveCommands(rt);
  (await loadModule<RegisterModule>("tools/tutor-turn.ts")).register(rt);

  try {
    await run({ rt, commands, tools, handlers });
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

function hook(handlers: Map<string, HookHandler[]>, event: string): HookHandler {
  const list = handlers.get(event) ?? [];
  assert.equal(list.length, 1, `the extension registers one '${event}' hook`);
  return list[0] as HookHandler;
}

function textOf(result: { content: Array<{ type: string; text?: string }> }): string {
  return result.content.map((part) => part.text ?? "").join("\n");
}

/** Builds the schema of learner version 13, before investigations existed. */
function buildVersion13(path: string): void {
  const legacy = new DatabaseSync(path);
  try {
    legacy.exec("CREATE TABLE migrations (version INTEGER PRIMARY KEY)");
    for (const migration of MIGRATIONS.filter((entry) => entry.version <= 13)) {
      legacy.exec(migration.sql);
      legacy.prepare("INSERT INTO migrations (version) VALUES (?)").run(migration.version);
    }
  } finally {
    legacy.close();
  }
}

describe("S-106 runtime — investigation", () => {
  it("a tutor critique before the first solution is refused and logged", async () => {
    await withRuntime(async ({ rt, commands, tools }) => {
      const ui = captureUi();
      await command(commands, "investigate").handler("Por que o céu é azul?", ui.ctx);

      const investigation = rt.store.activeInvestigation();
      assert.ok(investigation, "the investigation is open");
      assert.equal(investigation.phase, "formulate");
      assert.deepEqual(
        rt.store.listInvestigationEntries(investigation.investigationId).map((entry) => entry.kind),
        ["question"],
      );

      const result = await tool(tools, "tutor_turn").execute(
        "call-critique-too-early",
        {
          phase: "formulate",
          actionKind: "critique",
          instruction: "Sua solução não mostra a dispersão.",
          sourceVisibility: "hidden",
          hintLevel: "none",
          diagnosis: null,
        },
        undefined,
        undefined,
        ui.ctx,
      );

      assert.match(textOf(result), /REJECTED/);
      assert.equal(
        rt.store.listInvestigationEntries(investigation.investigationId).some((entry) => entry.kind === "critique"),
        false,
        "a refused critique is not an entry",
      );
      assert.equal(rt.store.activeInvestigation()?.phase, "formulate", "the phase does not move");

      const refusals = rt.store.listInvestigationRefusals(investigation.investigationId);
      assert.equal(refusals.length, 1, "the refused turn is logged");
      assert.equal(refusals[0]?.action, "critique");
      assert.match(refusals[0]?.reason ?? "", /first solution/);

      // `/investigate close` ends it even before a first solution, keeping the
      // empty outcome as an abandoned investigation.
      await command(commands, "investigate").handler("close", ui.ctx);
      assert.equal(rt.store.activeInvestigation(), null, "the investigation is closed");
      const closed = rt.store.getInvestigation(investigation.investigationId);
      assert.equal(closed?.phase, "closed");
      assert.equal(closed?.outcome, null);
      assert.ok(closed?.closedAt, "closing timestamps the investigation");
    });
  });

  it("an investigation survives a restart with its phase and entries", async () => {
    await withRuntime(async ({ rt, commands, handlers }) => {
      const ui = captureUi();
      const at = new Date().toISOString();
      await command(commands, "investigate").handler("Como medir o espaçamento d?", ui.ctx);

      const investigation = rt.store.activeInvestigation();
      assert.ok(investigation, "the investigation is open");
      const id = investigation.investigationId;

      // The learner's next message is the first solution, stored before any critique.
      await hook(handlers, "input")({ text: "Pela Lei de Bragg, 2d senθ = nλ." }, ui.ctx);
      assert.equal(rt.store.getInvestigation(id)?.phase, "critique");
      assert.deepEqual(
        rt.store.listInvestigationEntries(id).map((entry) => entry.kind),
        ["question", "first_solution"],
      );

      const critique = rt.store.recordInvestigationCritique(id, "A conta não mostra o fator n.", at);
      assert.equal(critique.ok, true);
      await hook(handlers, "input")({ text: "Revisão: 2d senθ = nλ, com n inteiro." }, ui.ctx);
      assert.deepEqual(
        rt.store.listInvestigationEntries(id).map((entry) => entry.kind),
        ["question", "first_solution", "critique", "revision"],
      );

      // A fresh store on the same file is a restart: only SQLite survived.
      const reopened = new SqliteLearnerStore(rt.paths.learnerDb);
      try {
        const resumed = reopened.activeInvestigation();
        assert.ok(resumed, "the open investigation is found after the restart");
        assert.equal(resumed.investigationId, id);
        assert.equal(resumed.phase, "revision");
        assert.equal(resumed.question, "Como medir o espaçamento d?");
        assert.deepEqual(
          reopened.listInvestigationEntries(id).map((entry) => entry.kind),
          ["question", "first_solution", "critique", "revision"],
        );
        assert.deepEqual(
          reopened.listInvestigationEntries(id).map((entry) => entry.text),
          [
            "Como medir o espaçamento d?",
            "Pela Lei de Bragg, 2d senθ = nλ.",
            "A conta não mostra o fator n.",
            "Revisão: 2d senθ = nλ, com n inteiro.",
          ],
        );
      } finally {
        reopened.close();
      }

      // Earlier entries are evidence: the table refuses every edit.
      const raw = new DatabaseSync(rt.paths.learnerDb);
      try {
        assert.throws(() => raw.prepare("UPDATE investigation_entries SET text = 'editado'").run(), /append-only/);
      } finally {
        raw.close();
      }
    });
  });

  it("a learner database at version 13 migrates to 15", () => {
    const dir = mkdtempSync(join(tmpdir(), "learnos-investigation-v13-"));
    try {
      const path = join(dir, "learner.sqlite");
      buildVersion13(path);

      const db = openDatabase(path);
      try {
        const versions = db
          .prepare("SELECT version FROM migrations ORDER BY version")
          .all()
          .map((row) => Number(row["version"]));
        assert.equal(versions.at(-1), 21);

        for (const table of ["investigations", "investigation_entries", "investigation_refusals"]) {
          assert.ok(
            db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table),
            `${table} is created by migration 14`,
          );
        }
      } finally {
        db.close();
      }

      const store = new SqliteLearnerStore(path);
      try {
        const opened = store.openInvestigation("Pergunta legada", "2026-11-23T12:00:00.000Z");
        assert.equal(opened.phase, "formulate");
        assert.equal(opened.outcome, null);
        assert.deepEqual(
          store.listInvestigationEntries(opened.investigationId).map((entry) => entry.kind),
          ["question"],
        );
      } finally {
        store.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
