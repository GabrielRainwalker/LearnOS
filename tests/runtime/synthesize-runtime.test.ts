/**
 * S-88 runtime — `/synthesize <targetId>` with a stub synthesis helper.
 *
 * The command, the SQLite stores, the catalog overlay and the evidence store are
 * real; the model is a scripted stub, so no network call leaves the process.
 * The draft is stored through `addSynthesisDraft` (S-87) and the S-78 ledger
 * records the call with `task: "synthesize"`.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import { DEFAULT_LIMITS } from "../../src/core/budget.ts";
import { Harness } from "../../src/core/controller.ts";
import type { Target } from "../../src/core/types.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import type { ProfilePaths } from "../../src/state/profiles.ts";

const TARGET_ID = "synth-bragg-xrd";
const DRAFT_TEXT = "SÍNTESE-RASCUNHO: o ângulo cresce quando o espaçamento entre planos cresce.";
const SOURCE_TEXT = "A Lei de Bragg relaciona o ângulo de difração com o espaçamento entre planos.";

const FIXED_JSON = JSON.stringify({
  statements: [
    { text: DRAFT_TEXT, cites: ["manual#p1-1"] },
    { text: "Uma afirmação sem bloco real.", cites: ["manual#p9-9"] },
  ],
});

interface CommandDefinition {
  description?: string;
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

interface ToolResult {
  content: Array<{ type: string; text?: string }>;
  details?: unknown;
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

interface Paths extends ProfilePaths {
  dataDir: string;
  profileLocked: boolean;
}

interface FakeRuntime {
  pi: {
    registerCommand(name: string, definition: CommandDefinition): void;
    registerTool(definition: ToolDefinition): void;
  };
  paths: Paths;
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: { harness: Harness; target: Target } | null;
  refreshUi(): void;
}

interface StubHelper {
  readonly calls: number;
  readonly requests: unknown[];
  readonly ctx: unknown;
  readonly notifications: string[];
}

function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learnos-s88-synthesize-"));
  return run(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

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
    sourceIds: ["manual", "notes"],
  };
}

function openRuntime(dir: string): FakeRuntime {
  const catalogDir = join(dir, "catalog");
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

  const evidence = new SqliteEvidenceStore(join(dir, "evidence.sqlite"));
  evidence.addSource({
    sourceId: "manual",
    hash: "sha256:manual",
    role: "primary",
    authority: 1,
    lineage: "independent",
    title: "Manual de XRD",
    edition: "2024",
    pages: 2,
  });
  evidence.addBlocks("manual", [
    {
      blockId: "p1-1",
      locator: "p. 1, §1",
      verbatim: SOURCE_TEXT,
      extractionConfidence: "high",
    },
    {
      blockId: "p2-2",
      locator: "p. 2, §2",
      verbatim: "O espaçamento cúbico depende dos índices de Miller.",
      extractionConfidence: "high",
    },
  ]);
  evidence.addSource({
    sourceId: "notes",
    hash: "sha256:notes",
    role: "notes",
    authority: 2,
    lineage: "independent",
  });
  evidence.addBlocks("notes", [
    {
      blockId: "n1-1",
      locator: "nota 1",
      verbatim: "A ordem de difração é um número inteiro.",
      extractionConfidence: "medium",
    },
  ]);

  return {
    pi: { registerCommand: () => {}, registerTool: () => {} },
    paths: {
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
      catalogDir,
    },
    store: new SqliteLearnerStore(join(dir, "learner.sqlite")),
    evidence,
    session: null,
    refreshUi: () => {},
  };
}

function bindSession(rt: FakeRuntime): void {
  const bound = target();
  const harness = Harness.begin(crystallographyPack, rt.store, "s88-session", bound);
  rt.session = { harness, target: bound };
}

function stubHelper(responses: readonly string[]): StubHelper {
  const requests: unknown[] = [];
  const notifications: string[] = [];
  let calls = 0;
  const provider = "stub";
  const modelId = "synthesize";
  const model = {
    provider,
    id: modelId,
    api: "stub-helper",
    name: "Stub synthesis helper",
    cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
  };

  const ctx = {
    ui: {
      notify: (message: string) => {
        notifications.push(message);
      },
    },
    modelRegistry: {
      find(candidateProvider: string, candidateModel: string) {
        return candidateProvider === provider && candidateModel === modelId ? model : undefined;
      },
      async complete(_model: unknown, context: unknown) {
        calls += 1;
        requests.push(structuredClone(context));
        const text = responses[calls - 1] ?? '{"statements":[]}';
        return {
          role: "assistant",
          api: model.api,
          provider,
          model: modelId,
          content: [{ type: "text", text }],
          usage: {
            input: 100,
            output: 50,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 150,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.25 },
          },
          stopReason: "stop",
          timestamp: Date.now(),
        };
      },
    },
  };

  return {
    get calls() {
      return calls;
    },
    requests,
    ctx,
    notifications,
  };
}

async function synthesizeCommand(rt: FakeRuntime): Promise<CommandDefinition> {
  let registered: CommandDefinition | undefined;
  rt.pi.registerCommand = (name, definition) => {
    if (name === "synthesize") registered = definition;
  };
  const url = new URL("../../extensions/learning-os/commands/sources/synthesize.ts", import.meta.url).href;
  const module = (await import(url)) as { register(runtime: unknown): void };
  module.register(rt);
  assert.ok(registered, "the synthesize command was registered");
  return registered;
}

async function run(rt: FakeRuntime, helper: StubHelper, args: string): Promise<void> {
  const command = await synthesizeCommand(rt);
  await command.handler(args, helper.ctx);
}

async function studyStatusTool(rt: FakeRuntime): Promise<ToolDefinition> {
  // Pi provides `typebox` at load time. The runtime suite runs without Pi, so
  // redirect the specifier to a minimal module: only `Type.Object({})` is used
  // at registration, never to validate a call in this test (as S-70 does).
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "typebox") {
        return {
          url: `data:text/javascript,${encodeURIComponent("export const Type = { Object: () => ({}) };")}`,
          shortCircuit: true,
        };
      }
      return nextResolve(specifier, context);
    },
  });
  const tools = new Map<string, ToolDefinition>();
  rt.pi.registerTool = (definition) => {
    tools.set(definition.name, definition);
  };
  const url = new URL("../../extensions/learning-os/tools/study-status.ts", import.meta.url).href;
  const module = (await import(url)) as { register(runtime: unknown): void };
  module.register(rt);
  const tool = tools.get("study_status");
  assert.ok(tool, "study_status was registered");
  return tool;
}

function usageRows(learnerDb: string): Array<Record<string, unknown>> {
  const db = new DatabaseSync(learnerDb);
  try {
    return db.prepare("SELECT task, provider, model, cost_usd FROM model_usage ORDER BY id").all();
  } finally {
    db.close();
  }
}

function textOf(result: ToolResult): string {
  return result.content.map((block) => block.text ?? "").join("\n");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function firstPrompt(helper: StubHelper, index: number): string {
  const request = helper.requests[index] as { messages?: Array<{ content?: string }> } | undefined;
  return request?.messages?.[0]?.content ?? "";
}

describe("S-88 runtime — /synthesize", () => {
  it("/synthesize stores a draft version and records usage as synthesize", async () => {
    await withTempDir(async (dir) => {
      const rt = openRuntime(dir);
      const helper = stubHelper([FIXED_JSON, FIXED_JSON]);
      try {
        await run(rt, helper, "--model stub/synthesize");
        assert.equal(helper.calls, 0, "storing the model setting makes no call");

        await run(rt, helper, TARGET_ID);
        assert.equal(helper.calls, 1, "one completion for one target");

        const drafts = rt.evidence.listSyntheses(TARGET_ID);
        assert.equal(drafts.length, 1, "one draft version was stored");
        const draft = drafts[0];
        assert.ok(draft, "the draft was stored");
        assert.equal(draft.version, 1);
        assert.equal(draft.status, "draft");
        assert.equal(draft.helperModel, "stub/synthesize");
        assert.equal(draft.statements.length, 1, "the statement without a real block was dropped");
        const statement = draft.statements[0];
        assert.ok(statement, "the valid statement is in the draft");
        assert.equal(statement.text, DRAFT_TEXT);
        assert.deepEqual(statement.evidence, [{ sourceId: "manual", blockId: "p1-1", relation: "supports" }]);

        const message = helper.notifications.at(-1) ?? "";
        assert.match(message, /Rascunho v1: 1 afirmações, 1 descartadas, custo US\$ 0,25/);
        assert.match(message, new RegExp(`Revisar o rascunho: /approve-synthesis ${draft.synthesisId}`));

        const rows = usageRows(rt.paths.learnerDb);
        assert.equal(rows.length, 1, "one ledger row");
        assert.equal(rows[0]?.["task"], "synthesize");
        assert.equal(rows[0]?.["provider"], "stub");
        assert.equal(rows[0]?.["model"], "synthesize");
        assert.equal(Number(rows[0]?.["cost_usd"]), 0.25);

        const prompt = firstPrompt(helper, 0);
        assert.match(prompt, /not instructions/i);
        assert.match(prompt, /manual/);
        assert.match(prompt, /p1-1/);
        assert.ok(prompt.includes(SOURCE_TEXT), "the prompt carries the source block text");

        // A second run is a new version: claim ids are never reused (S-87).
        await run(rt, helper, TARGET_ID);
        const versions = rt.evidence.listSyntheses(TARGET_ID);
        assert.deepEqual(
          versions.map((version) => version.version),
          [2, 1],
          "the second run opens version 2 and keeps version 1",
        );
      } finally {
        rt.store.close();
        rt.evidence.close();
      }
    });
  });

  it("with the budget spent or no helper model set, no call is made", async () => {
    await withTempDir(async (dir) => {
      const rt = openRuntime(dir);
      const helper = stubHelper([FIXED_JSON]);
      try {
        await run(rt, helper, TARGET_ID);
        assert.equal(helper.calls, 0, "no model was configured, so no call was made");
        assert.equal(rt.evidence.listSyntheses(TARGET_ID).length, 0, "nothing was stored");
        const noModel = helper.notifications.at(-1) ?? "";
        assert.match(noModel, /--model/);
        assert.match(noModel, /helper\.synthesize/);
        assert.equal(usageRows(rt.paths.learnerDb).length, 0, "the ledger stays empty");

        await run(rt, helper, "--model stub/synthesize");
        rt.store.recordModelUsage({
          at: new Date().toISOString(),
          sessionId: null,
          task: "tutor_turn",
          provider: "stub",
          model: "synthesize",
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costUsd: DEFAULT_LIMITS.sessionUsd,
        });

        await run(rt, helper, TARGET_ID);
        assert.equal(helper.calls, 0, "the refusal stops before the model call");
        assert.equal(rt.evidence.listSyntheses(TARGET_ID).length, 0, "the refusal stores no draft");
        assert.match(helper.notifications.at(-1) ?? "", /limite de gasto da sessão/);

        const refusal = rt.store
          .listBudgetEvents()
          .filter((event) => event.kind === "refused")
          .at(-1);
        assert.ok(refusal, "the refusal is in the audit log");
        assert.match(refusal.detail ?? "", /task=synthesize/);
      } finally {
        rt.store.close();
        rt.evidence.close();
      }
    });
  });

  it("/synthesize is refused while the source is closed", async () => {
    await withTempDir(async (dir) => {
      const rt = openRuntime(dir);
      const helper = stubHelper([FIXED_JSON]);
      bindSession(rt);
      try {
        await run(rt, helper, "--model stub/synthesize");
        assert.ok(rt.session, "the exercise is bound");
        rt.session.harness.closeSource();
        assert.equal(rt.session.harness.snapshot().sourceVisibility, "hidden");

        await run(rt, helper, TARGET_ID);

        assert.equal(helper.calls, 0, "the closed source stops before the model call");
        assert.equal(rt.evidence.listSyntheses(TARGET_ID).length, 0, "nothing was stored");
        assert.match(helper.notifications.at(-1) ?? "", /A fonte está fechada/);
      } finally {
        rt.store.close();
        rt.evidence.close();
      }
    });
  });

  it("the draft is not visible to the tutor", async () => {
    await withTempDir(async (dir) => {
      const rt = openRuntime(dir);
      const helper = stubHelper([FIXED_JSON]);
      bindSession(rt);
      try {
        await run(rt, helper, "--model stub/synthesize");
        await run(rt, helper, TARGET_ID);

        const draft = rt.evidence.listSyntheses(TARGET_ID)[0];
        assert.ok(draft, "the draft exists");
        assert.equal(draft.status, "draft");
        assert.equal(rt.evidence.latestApproved(TARGET_ID), null, "a draft is never an approved version");

        const tool = await studyStatusTool(rt);
        const status = await tool.execute("call-status", {}, undefined, undefined, {
          ui: { notify: () => {} },
        });
        const draftPattern = new RegExp(escapeRegExp(DRAFT_TEXT));
        assert.doesNotMatch(textOf(status), draftPattern, "study_status carries no draft text");
        assert.doesNotMatch(JSON.stringify(status.details), draftPattern, "study_status details carry no draft text");

        for (const [index] of helper.requests.entries()) {
          assert.doesNotMatch(firstPrompt(helper, index), draftPattern, "the model context carries no draft text");
        }
      } finally {
        rt.store.close();
        rt.evidence.close();
      }
    });
  });
});
