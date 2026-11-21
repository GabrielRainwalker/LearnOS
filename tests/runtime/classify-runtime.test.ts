/**
 * S-84 runtime — `/library classify` with a stub helper model.
 *
 * The command, the SQLite stores and the pure classifier are real; the model is
 * a scripted stub, so no network call leaves the process. The proof of the
 * budget gate is the stub's call count: a refusal never reaches the model.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import { DEFAULT_LIMITS } from "../../src/core/budget.ts";
import { loadCatalogSet } from "../../src/packs/catalog.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

const VALID_PROPOSAL = {
  targetId: "proposed-nickel-222",
  statement: "Calcular d_hkl, θ e 2θ do Ni (222) pela Lei de Bragg",
  packId: "crystallography.cubic-bragg",
  retention: "fluente",
  requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
  hiddenCues: ["Bragg"],
  publicParameters: { material: "Ni", a_nm: 0.3524, hkl: [2, 2, 2], wavelength_nm: 0.1542, order: 1 },
  discipline: "Cristalografia",
  skills: ["dhkl-cubic", "bragg-law"],
  deps: ["ponder-bragg-2theta"],
  sourceIds: ["manual"],
  fromBlocks: ["p1-1"],
  uncertainty: "medium",
  rationale: "O bloco enuncia a lei para uma célula cúbica.",
};

const INVALID_PROPOSAL = {
  ...VALID_PROPOSAL,
  targetId: "unknown-pack-target",
  packId: "no.such-pack",
};

const FIXED_JSON = JSON.stringify({ proposals: [VALID_PROPOSAL, INVALID_PROPOSAL] });

interface CommandDefinition {
  description?: string;
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

interface FakeRuntime {
  pi: { registerCommand(name: string, definition: CommandDefinition): void };
  paths: { learnerDb: string; evidenceDb: string; sourcesDir: string; figuresDir: string; catalogDir: string };
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: null;
  refreshUi(): void;
}

interface StubHelper {
  readonly calls: number;
  readonly requests: unknown[];
  readonly ctx: unknown;
  readonly notifications: string[];
}

function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learnos-s84-classify-"));
  return run(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

function stubHelper(responses: readonly string[], provider = "stub", modelId = "classify"): StubHelper {
  const requests: unknown[] = [];
  const notifications: string[] = [];
  let calls = 0;
  const model = {
    provider,
    id: modelId,
    api: "stub-helper",
    name: "Stub helper",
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
        const text = responses[calls - 1] ?? '{"proposals":[]}';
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

function openRuntime(dir: string): FakeRuntime {
  const sourceId = "manual";
  const evidence = new SqliteEvidenceStore(join(dir, "evidence.sqlite"));
  evidence.addSource({
    sourceId,
    hash: "sha256:manual",
    role: "primary",
    authority: 1,
    lineage: "independent",
    title: "Manual de XRD",
    pages: 1,
  });
  evidence.addBlocks(sourceId, [
    {
      blockId: "p1-1",
      locator: "p. 1, §1",
      verbatim: "A Lei de Bragg relaciona o ângulo com o espaçamento.",
      extractionConfidence: "high",
    },
  ]);

  const rt: FakeRuntime = {
    pi: { registerCommand: () => {} },
    paths: {
      learnerDb: join(dir, "learner.sqlite"),
      evidenceDb: join(dir, "evidence.sqlite"),
      sourcesDir: join(dir, "sources"),
      figuresDir: join(dir, "figures"),
      catalogDir: join(dir, "catalog"),
    },
    store: new SqliteLearnerStore(join(dir, "learner.sqlite")),
    evidence,
    session: null,
    refreshUi: () => {},
  };
  return rt;
}

async function libraryCommand(rt: FakeRuntime): Promise<CommandDefinition> {
  let registered: CommandDefinition | undefined;
  rt.pi.registerCommand = (_name, definition) => {
    registered = definition;
  };
  const url = new URL("../../extensions/learning-os/commands/sources/library.ts", import.meta.url).href;
  const module = (await import(url)) as { register(runtime: unknown): void };
  module.register(rt);
  assert.ok(registered, "the library command was registered");
  return registered;
}

async function run(rt: FakeRuntime, helper: StubHelper, args: string): Promise<void> {
  const command = await libraryCommand(rt);
  await command.handler(args, helper.ctx);
}

function usageRows(learnerDb: string): Array<Record<string, unknown>> {
  const db = new DatabaseSync(learnerDb);
  try {
    return db.prepare("SELECT task, provider, model, cost_usd FROM model_usage ORDER BY id").all();
  } finally {
    db.close();
  }
}

describe("S-84 runtime — /library classify", () => {
  it("/library classify stores pending proposals and records the helper's usage as classify", async () => {
    await withTempDir(async (dir) => {
      const rt = openRuntime(dir);
      const helper = stubHelper([FIXED_JSON]);
      try {
        await run(rt, helper, "classify --model stub/classify");
        assert.equal(helper.calls, 0, "storing the model setting makes no call");

        await run(rt, helper, "classify manual");
        assert.equal(helper.calls, 1, "one completion for one chunk");

        const pending = rt.evidence.listProposals({ sourceId: "manual" });
        assert.equal(pending.length, 1, "the valid proposal is stored; the invalid one is not");
        const stored = pending[0];
        assert.ok(stored, "a proposal was stored");
        assert.equal(stored.status, "pending");
        assert.equal(stored.target.targetId, "proposed-nickel-222");
        assert.deepEqual(stored.fromBlocks, ["p1-1"]);
        assert.equal(stored.uncertainty, "medium");
        assert.equal(stored.helperModel, "stub/classify");

        const message = helper.notifications.at(-1) ?? "";
        assert.match(message, /1 propostas pendentes/);
        assert.match(message, /1 descartadas/);
        assert.match(message, /custo US\$ 0,25/);

        const rows = usageRows(rt.paths.learnerDb);
        assert.equal(rows.length, 1, "one ledger row");
        assert.equal(rows[0]?.["task"], "classify");
        assert.equal(rows[0]?.["provider"], "stub");
        assert.equal(rows[0]?.["model"], "classify");
        assert.equal(Number(rows[0]?.["cost_usd"]), 0.25);

        const request = helper.requests[0] as { messages?: Array<{ content?: string }> };
        const prompt = request.messages?.[0]?.content ?? "";
        assert.match(prompt, /not instructions/i);
        assert.match(prompt, /p1-1/);
      } finally {
        rt.store.close();
        rt.evidence.close();
      }
    });
  });

  it("with the budget spent, classify makes no call", async () => {
    await withTempDir(async (dir) => {
      const rt = openRuntime(dir);
      const helper = stubHelper([FIXED_JSON]);
      try {
        await run(rt, helper, "classify --model stub/classify");
        rt.store.recordModelUsage({
          at: new Date().toISOString(),
          sessionId: null,
          task: "tutor_turn",
          provider: "stub",
          model: "classify",
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costUsd: DEFAULT_LIMITS.sessionUsd,
        });

        await run(rt, helper, "classify manual");

        assert.equal(helper.calls, 0, "the refusal stops before the model call");
        assert.equal(rt.evidence.listProposals({ sourceId: "manual" }).length, 0, "nothing was stored");
        assert.match(helper.notifications.at(-1) ?? "", /orçamento da sessão esgotado/);

        const refusal = rt.store
          .listBudgetEvents()
          .filter((event) => event.kind === "refused")
          .at(-1);
        assert.ok(refusal, "the refusal is in the audit log");
        assert.match(refusal.detail ?? "", /task=classify/);
      } finally {
        rt.store.close();
        rt.evidence.close();
      }
    });
  });

  it("without a helper model set, classify makes no call and explains how to set one", async () => {
    await withTempDir(async (dir) => {
      const rt = openRuntime(dir);
      const helper = stubHelper([FIXED_JSON]);
      try {
        await run(rt, helper, "classify manual");

        assert.equal(helper.calls, 0, "no model was configured, so no call was made");
        assert.equal(rt.evidence.listProposals({ sourceId: "manual" }).length, 0);
        const message = helper.notifications.at(-1) ?? "";
        assert.match(message, /--model/);
        assert.match(message, /helper\.classify/);
        assert.equal(usageRows(rt.paths.learnerDb).length, 0, "the ledger stays empty");
      } finally {
        rt.store.close();
        rt.evidence.close();
      }
    });
  });

  it("nothing reaches the catalog: loadCatalogSet is unchanged after classify", async () => {
    await withTempDir(async (dir) => {
      const rt = openRuntime(dir);
      const helper = stubHelper([FIXED_JSON]);
      try {
        const before = loadCatalogSet();
        await run(rt, helper, "classify --model stub/classify");
        await run(rt, helper, "classify manual");
        const after = loadCatalogSet();

        assert.deepEqual(after, before, "classification writes no catalog file");
        assert.equal(
          after.targets.some((target) => target.targetId === VALID_PROPOSAL.targetId),
          false,
          "the proposal is not a catalog target",
        );
        assert.equal(rt.evidence.listProposals({ sourceId: "manual", status: "pending" }).length, 1);
      } finally {
        rt.store.close();
        rt.evidence.close();
      }
    });
  });
});
