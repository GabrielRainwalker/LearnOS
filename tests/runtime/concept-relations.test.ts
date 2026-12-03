/**
 * S-169 runtime — suggested relations, the learner's decision and the point
 * where an approved prerequisite starts counting.
 *
 * The catalog and the SQLite stores are real; only the Pi host and the helper
 * model are fakes. A suggestion is display-only until approved, a rejected
 * pair is never proposed again, and the approval path refuses a cycle before
 * writing the decision.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { nextTarget } from "../../src/core/course.ts";
import { blockingGaps, type Gap } from "../../src/core/gaps.ts";
import { buildMap, type MapNode } from "../../src/core/map.ts";
import type { SlotKind, Target } from "../../src/core/types.ts";
import { loadCatalogSet } from "../../src/packs/catalog.ts";
import type { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import type { SqliteLearnerStore } from "../../src/state/learner-store.ts";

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

interface FakeRuntime {
  pi: { registerCommand(name: string, definition: CommandDefinition): void };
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

interface StubContext {
  notifications: string[];
  calls: number;
  ctx: unknown;
  setResponse(text: string): void;
}

const DISCIPLINE = "Cristalografia";
const PONDER = "ponder-bragg-2theta";
const ALUMINIUM = "aluminium-bragg-200";
const NICKEL = "nickel-bragg-220";
const ARITHMETIC = "adicao-tres-grupos";

function stubContext(): StubContext {
  const notifications: string[] = [];
  let response = "[]";
  let calls = 0;
  const model = {
    provider: "stub",
    id: "relations-helper",
    api: "stub-relations",
    name: "Stub relations helper",
    cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
  };
  const ctx = {
    hasUI: true,
    cwd: process.cwd(),
    model,
    ui: {
      setStatus: () => {},
      setWidget: () => {},
      notify: (message: string) => {
        notifications.push(message);
      },
    },
    modelRegistry: {
      find() {
        return model;
      },
      async complete() {
        calls += 1;
        return {
          role: "assistant",
          api: model.api,
          provider: model.provider,
          model: model.id,
          content: [{ type: "text", text: response }],
          usage: {
            input: 100,
            output: 50,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 150,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          stopReason: "stop",
          timestamp: Date.now(),
        };
      },
    },
  };
  return {
    notifications,
    get calls() {
      return calls;
    },
    ctx,
    setResponse(text: string): void {
      response = text;
    },
  };
}

async function loadStores(): Promise<StoresModule> {
  const url = new URL("../../extensions/learning-os/stores.ts", import.meta.url).href;
  return (await import(url)) as StoresModule;
}

async function loadMapCommand(): Promise<{ register(rt: FakeRuntime): void }> {
  const url = new URL("../../extensions/learning-os/commands/adaptive/map.ts", import.meta.url).href;
  return (await import(url)) as { register(rt: FakeRuntime): void };
}

async function withRuntime(
  run: (context: { rt: FakeRuntime; commands: Map<string, CommandDefinition> }) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learnos-relations-runtime-"));
  const stores = await loadStores();
  const paths = stores.resolveDataPaths({
    LEARNING_OS_DATA_DIR: dir,
    LEARNING_OS_PROFILE_DIR: dir,
  });
  const handles = stores.openStores(paths);

  const commands = new Map<string, CommandDefinition>();
  const rt: FakeRuntime = {
    pi: {
      registerCommand(name, definition) {
        commands.set(name, definition);
      },
    },
    paths,
    store: handles.store,
    evidence: handles.evidence,
    session: null,
    refreshUi: () => {},
  };
  const module = await loadMapCommand();
  module.register(rt);

  try {
    await run({ rt, commands });
  } finally {
    handles.store.close();
    handles.evidence.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

function command(commands: Map<string, CommandDefinition>): CommandDefinition {
  const definition = commands.get("map");
  assert.ok(definition, "/map is registered");
  return definition;
}

async function runMap(commands: Map<string, CommandDefinition>, stub: StubContext, args: string): Promise<string> {
  await command(commands).handler(args, stub.ctx);
  return stub.notifications.at(-1) ?? "";
}

function catalogTarget(targetId: string): Target {
  const target = loadCatalogSet().targets.find((candidate) => candidate.targetId === targetId);
  assert.ok(target, `${targetId} is in the repository catalogs`);
  return target;
}

function seedSource(rt: FakeRuntime): void {
  rt.evidence.addSource({
    sourceId: "book-crystallography",
    hash: "hash-book",
    role: "primary",
    authority: 1,
    lineage: "independent",
    title: "Cristalografia",
  });
  rt.evidence.addBlocks("book-crystallography", [
    {
      blockId: "p-1",
      locator: "p. 1",
      verbatim: "A lei de Bragg relaciona o ângulo de difração com o espaçamento entre planos.",
      extractionConfidence: "high",
    },
  ]);
}

function relationJson(entries: readonly Record<string, unknown>[]): string {
  return JSON.stringify(entries);
}

function findNode(nodes: readonly MapNode[], targetId: string): MapNode | undefined {
  for (const node of nodes) {
    if (node.targetId === targetId) return node;
    const found = findNode(node.children, targetId);
    if (found !== undefined) return found;
  }
  return undefined;
}

function filledPonder(): Map<string, readonly SlotKind[]> {
  return new Map([[PONDER, catalogTarget(PONDER).requiredSlots]]);
}

describe("S-169 runtime — concept relations", () => {
  it("suggestions are stored as proposed and change no course order", async () => {
    await withRuntime(async ({ rt, commands }) => {
      const stub = stubContext();
      seedSource(rt);
      stub.setResponse(
        relationJson([
          {
            from: ARITHMETIC,
            to: ALUMINIUM,
            kind: "prerequisite",
            justification: "somar antes de calcular senos",
            quote: "A lei de Bragg relaciona o ângulo de difração com o espaçamento entre planos.",
            sourceId: "book-crystallography",
          },
        ]),
      );

      const message = await runMap(commands, stub, "suggest Cristalografia");
      assert.match(message, /proposta/);
      assert.equal(stub.calls, 1, "the helper was asked once");

      const relations = rt.evidence.listConceptRelations();
      assert.equal(relations.length, 1, "the suggestion was stored");
      assert.equal(relations[0]?.status, "proposed", "a suggestion starts proposed");
      assert.equal(relations[0]?.quote?.startsWith("A lei de Bragg"), true, "the verbatim quote was kept");

      const course = loadCatalogSet().courses.find((entry) => entry.courseId === "crystallography-cubic-bragg");
      assert.ok(course, "the crystallography course exists");
      const byId = new Map(loadCatalogSet().targets.map((target) => [target.targetId, target]));
      const before = nextTarget(course, byId, filledPonder());

      const withProposed = loadCatalogSet(undefined, rt.evidence.listConceptRelations());
      const proposedById = new Map(withProposed.targets.map((target) => [target.targetId, target]));
      assert.deepEqual(proposedById.get(ALUMINIUM)?.deps, byId.get(ALUMINIUM)?.deps, "a proposal changes no deps");
      assert.deepEqual(nextTarget(course, proposedById, filledPonder()), before, "a proposal changes no course order");
    });
  });

  it("an approved prerequisite joins deps for map, gaps and course order", async () => {
    await withRuntime(async ({ rt, commands }) => {
      const stub = stubContext();
      const known = loadCatalogSet().targets.map((target) => target.targetId);
      const [relation] = rt.evidence.addConceptRelations(
        [
          {
            from: ARITHMETIC,
            to: ALUMINIUM,
            kind: "prerequisite",
            justification: "a soma vem antes da lei de Bragg",
          },
        ],
        known,
      );
      assert.ok(relation, "the relation was stored");

      const message = await runMap(commands, stub, `relations approve ${relation.relationId}`);
      assert.match(message, /aprovada/);
      assert.equal(rt.evidence.getConceptRelation(relation.relationId)?.status, "approved");

      const catalog = loadCatalogSet(undefined, rt.evidence.listConceptRelations("approved"));
      const byId = new Map(catalog.targets.map((target) => [target.targetId, target]));
      const aluminium = byId.get(ALUMINIUM);
      assert.ok(aluminium, "the dependent is still in the catalog");
      assert.ok(aluminium.deps?.includes(ARITHMETIC), "the approved prerequisite joins deps");

      const arithmetic = byId.get(ARITHMETIC);
      assert.ok(arithmetic, "the prerequisite is still in the catalog");
      const tree = buildMap([arithmetic, aluminium], new Map());
      const root = tree.find((node) => node.targetId === ARITHMETIC);
      assert.ok(root, "the prerequisite opens the tree");
      assert.ok(findNode(root.children, ALUMINIUM), "the dependent is drawn under the approved prerequisite");

      const gap: Gap = {
        skill: "adicao-com-reagrupamento",
        diagnosis: "sem_modelo",
        attempts: ["a-1", "a-2"],
        sessions: 2,
        openedAt: "2026-11-29T10:00:00.000Z",
      };
      assert.equal(blockingGaps(aluminium, { targets: catalog.targets }, [gap]).length, 1);

      const course = catalog.courses.find((entry) => entry.courseId === "crystallography-cubic-bragg");
      assert.ok(course, "the crystallography course exists");
      const baseline = nextTarget(
        course,
        loadCatalogSet().targets.reduce((map, target) => map.set(target.targetId, target), new Map<string, Target>()),
        filledPonder(),
      );
      assert.deepEqual(baseline, { kind: "start", targetId: ALUMINIUM }, "without the relation, aluminium comes next");
      assert.deepEqual(
        nextTarget(course, byId, filledPonder()),
        { kind: "start", targetId: NICKEL },
        "the new prerequisite moves aluminium behind nickel in course order",
      );
    });
  });

  it("approving a prerequisite that would create a cycle is refused", async () => {
    await withRuntime(async ({ rt, commands }) => {
      const stub = stubContext();
      const known = loadCatalogSet().targets.map((target) => target.targetId);
      // nickel already depends on ponder; adding nickel before ponder closes it.
      const [relation] = rt.evidence.addConceptRelations(
        [
          {
            from: NICKEL,
            to: PONDER,
            kind: "prerequisite",
            justification: "tentativa de fechar o ciclo",
          },
        ],
        known,
      );
      assert.ok(relation, "the relation was stored the same way a suggestion is");

      const message = await runMap(commands, stub, `relations approve ${relation.relationId}`);
      assert.match(message, /ciclo/);
      assert.equal(
        rt.evidence.getConceptRelation(relation.relationId)?.status,
        "proposed",
        "the refused relation stays undecided",
      );
      assert.deepEqual(rt.evidence.listConceptRelations("approved"), [], "nothing reached deps");
    });
  });

  it("a rejected relation is not proposed again", async () => {
    await withRuntime(async ({ rt, commands }) => {
      const stub = stubContext();
      const known = loadCatalogSet().targets.map((target) => target.targetId);
      const [relation] = rt.evidence.addConceptRelations(
        [
          {
            from: NICKEL,
            to: ALUMINIUM,
            kind: "deepening",
            justification: "mesma lei, outro retículo",
          },
        ],
        known,
      );
      assert.ok(relation, "the relation was stored");

      const rejected = await runMap(commands, stub, `relations reject ${relation.relationId}`);
      assert.match(rejected, /recusada/);

      stub.setResponse(
        relationJson([
          {
            from: NICKEL,
            to: ALUMINIUM,
            kind: "deepening",
            justification: "mesma lei, outro retículo",
          },
        ]),
      );
      await runMap(commands, stub, "suggest Cristalografia");

      const relations = rt.evidence.listConceptRelations();
      assert.equal(relations.length, 1, "the rejected pair was not stored again");
      assert.equal(relations[0]?.status, "rejected");
    });
  });

  it("unknown targets are dropped and non-verbatim quotes are removed", async () => {
    await withRuntime(async ({ rt, commands }) => {
      const stub = stubContext();
      seedSource(rt);
      stub.setResponse(
        relationJson([
          {
            from: "nao-existe",
            to: ALUMINIUM,
            kind: "prerequisite",
            justification: "alvo inventado",
          },
          {
            from: NICKEL,
            to: ALUMINIUM,
            kind: "application",
            justification: "aplica a mesma lei",
            quote: "um trecho que não está na fonte",
            sourceId: "book-crystallography",
          },
          {
            from: PONDER,
            to: ALUMINIUM,
            kind: "deepening",
            justification: "mesma estrutura cúbica",
            quote: "A lei de Bragg relaciona o ângulo de difração com o espaçamento entre planos.",
            sourceId: "book-crystallography",
          },
        ]),
      );

      await runMap(commands, stub, "suggest Cristalografia");

      const relations = rt.evidence.listConceptRelations();
      assert.equal(relations.length, 2, "the unknown target was dropped");
      assert.equal(
        relations.some((relation) => relation.from === "nao-existe"),
        false,
      );

      const withoutQuote = relations.find((relation) => relation.from === NICKEL);
      assert.ok(withoutQuote, "the relation with a bad quote kept its justification");
      assert.equal(withoutQuote.quote, undefined, "the non-verbatim quote was removed");
      assert.match(withoutQuote.justification, /sem citação/);

      const withQuote = relations.find((relation) => relation.from === PONDER);
      assert.ok(withQuote, "the relation with a verbatim quote was kept");
      assert.equal(withQuote.quote, "A lei de Bragg relaciona o ângulo de difração com o espaçamento entre planos.");
      assert.equal(withQuote.sourceId, "book-crystallography");
      assert.equal(withQuote.locator, "p. 1");
    });
  });
});
