/**
 * S-160 runtime — `/deepen` with a scripted comparative helper.
 *
 * The command, the SQLite stores and the catalog overlay are real; the model is
 * a stub, so no call leaves the process. The test pins the contract:
 *
 *  - a locked subject is refused with the reason and nothing is called;
 *  - every stored claim keeps the locator of each source it cites;
 *  - a claim whose quote is not verbatim in its source is dropped and listed;
 *  - approving the synthesis fills no slot;
 *  - practice items come only from blocks of the added sources.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { ExerciseState, SlotKind, Target } from "../../src/core/types.ts";
import type { ReadingItem } from "../../src/state/evidence-store.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import type { ProfilePaths } from "../../src/state/profiles.ts";

const TARGET_ID = "cmp-bragg";
const LOCKED_TARGET_ID = "cmp-locked";
const BASE_SOURCE = "manual";
const ADDED_SOURCE = "paper";

const BASE_TEXT = "A Lei de Bragg relaciona o ângulo de difração com o espaçamento entre planos.";
const PAPER_TEXT = "O artigo acrescenta que a intensidade difratada depende do fator de estrutura.";
const BASE_QUOTE = "A Lei de Bragg relaciona o ângulo de difração";
const PAPER_QUOTE = "a intensidade difratada depende do fator de estrutura";
const INVENTED_QUOTE = "este trecho não existe em nenhum bloco";

const COMMON_TEXT = "O espaçamento entre planos entra no ângulo de difração.";
const ADDED_TEXT = "A intensidade difratada depende do fator de estrutura.";
const DIVERGENCE_TEXT = "O artigo trata a intensidade como resultado do fator de estrutura.";
const BAD_TEXT = "Uma afirmação cujo trecho não existe na fonte.";

const SYNTHESIS_JSON = JSON.stringify({
  claims: [
    {
      kind: "common",
      text: COMMON_TEXT,
      cites: [
        { pair: `${BASE_SOURCE}#p1-1`, quote: BASE_QUOTE },
        { pair: `${ADDED_SOURCE}#r1`, quote: PAPER_QUOTE },
      ],
    },
    {
      kind: "added",
      text: ADDED_TEXT,
      cites: [{ pair: `${ADDED_SOURCE}#r1`, quote: PAPER_QUOTE }],
    },
    {
      kind: "divergence",
      text: DIVERGENCE_TEXT,
      cites: [{ pair: `${ADDED_SOURCE}#r1`, quote: PAPER_QUOTE }],
    },
    {
      kind: "divergence",
      text: BAD_TEXT,
      cites: [{ pair: `${ADDED_SOURCE}#r1`, quote: INVENTED_QUOTE }],
    },
  ],
});

const PRACTICE_JSON = JSON.stringify({
  items: [
    {
      kind: "short",
      category: "reconhecer",
      prompt: "O que o artigo acrescenta sobre a intensidade difratada?",
      key: { kind: "short", answer: "depende do fator de estrutura" },
      citations: [{ blockId: `${ADDED_SOURCE}#r1`, quote: PAPER_QUOTE }],
    },
    {
      kind: "short",
      category: "aplicar",
      prompt: "O que o livro base diz sobre o ângulo de difração?",
      key: { kind: "short", answer: "depende do espaçamento" },
      citations: [{ blockId: `${BASE_SOURCE}#p1-1`, quote: BASE_QUOTE }],
    },
    {
      kind: "short",
      category: "relacionar",
      prompt: "Qual é o trecho inventado?",
      key: { kind: "short", answer: "nenhum" },
      citations: [{ blockId: `${ADDED_SOURCE}#r1`, quote: INVENTED_QUOTE }],
    },
  ],
});

interface CommandDefinition {
  description?: string;
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

interface Paths extends ProfilePaths {
  dataDir: string;
  profileLocked: boolean;
}

interface FakeRuntime {
  pi: { registerCommand(name: string, definition: CommandDefinition): void };
  paths: Paths;
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: null;
  refreshUi(): void;
}

interface StubHelper {
  readonly calls: number;
  readonly notifications: string[];
  readonly ctx: unknown;
}

function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learnos-s160-deepen-"));
  return run(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

function unlockedTarget(): Target {
  return {
    targetId: TARGET_ID,
    statement: "Comparar a Lei de Bragg com um artigo de revisão sobre difração.",
    domainId: "reading.generic",
    domainVersion: "1.0.0",
    retention: "fluente",
    requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
    hiddenCues: [],
    publicParameters: { sourceId: BASE_SOURCE, chapterOrd: 1, category: "reconhecer", itemId: "manual-cap1-1" },
    discipline: "Difração",
    sourceIds: [BASE_SOURCE, ADDED_SOURCE],
  };
}

function lockedTarget(): Target {
  return {
    targetId: LOCKED_TARGET_ID,
    statement: "Estudar a Lei de Bragg pela primeira vez.",
    domainId: "reading.generic",
    domainVersion: "1.0.0",
    retention: "consultar",
    requiredSlots: ["closed_production"],
    hiddenCues: [],
    publicParameters: { sourceId: BASE_SOURCE, chapterOrd: 1, category: "reconhecer", itemId: "manual-cap1-2" },
    discipline: "Difração",
    sourceIds: [BASE_SOURCE],
  };
}

function exercise(sessionId: string, target: Target, slots: readonly SlotKind[]): ExerciseState {
  return {
    sessionId,
    target,
    phase: "ClosedAttempt",
    sourceVisibility: "hidden",
    hintLevel: "none",
    currentItem: { itemId: target.targetId, publicParameters: target.publicParameters, kind: "original" },
    attempts: [],
    slots: slots.map((slot) => ({
      targetId: target.targetId,
      slot,
      attemptId: `${sessionId}-${slot}`,
      filledAt: "2026-11-29T10:00:00.000Z",
    })),
    violations: [],
    lastDiagnosis: null,
    schedule: null,
    itemTainted: false,
    retrievalSessionId: null,
    rejectionStreak: 0,
    mode: "study",
    deadlineAt: null,
    submittedAt: null,
  };
}

function openRuntime(dir: string): FakeRuntime {
  const catalogDir = join(dir, "catalog");
  mkdirSync(catalogDir, { recursive: true });
  writeFileSync(
    join(catalogDir, "overlay.json"),
    JSON.stringify({
      packId: "reading.generic",
      version: "1.0.0",
      targets: [unlockedTarget(), lockedTarget()],
      courses: [],
    }),
  );

  const evidence = new SqliteEvidenceStore(join(dir, "evidence.sqlite"));
  evidence.addSource({
    sourceId: BASE_SOURCE,
    hash: "sha256:manual",
    role: "primary",
    authority: 1,
    lineage: "independent",
    title: "Manual de XRD",
    pages: 10,
  });
  evidence.addBlocks(BASE_SOURCE, [
    { blockId: "p1-1", locator: "p. 1, §1", verbatim: BASE_TEXT, extractionConfidence: "high" },
  ]);
  evidence.addSource({
    sourceId: ADDED_SOURCE,
    hash: "sha256:paper",
    role: "secondary",
    authority: 2,
    lineage: "independent",
    title: "Artigo de revisão",
    pages: 4,
  });
  evidence.addBlocks(ADDED_SOURCE, [
    { blockId: "r1", locator: "§2", verbatim: PAPER_TEXT, extractionConfidence: "high" },
  ]);

  const store = new SqliteLearnerStore(join(dir, "learner.sqlite"));
  store.save(exercise("s160-unlocked", unlockedTarget(), ["closed_production", "new_item_execution"]));
  store.save(exercise("s160-locked", lockedTarget(), []));

  return {
    pi: { registerCommand: () => {} },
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
    store,
    evidence,
    session: null,
    refreshUi: () => {},
  };
}

function stubHelper(responses: readonly string[]): StubHelper {
  const notifications: string[] = [];
  let calls = 0;
  const provider = "stub";
  const modelId = "compare";
  const model = {
    provider,
    id: modelId,
    api: "stub-helper",
    name: "Stub comparative helper",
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
      async complete() {
        const text = responses[calls] ?? '{"claims":[]}';
        calls += 1;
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
    notifications,
    ctx,
  };
}

async function commandsFor(rt: FakeRuntime): Promise<Map<string, CommandDefinition>> {
  const commands = new Map<string, CommandDefinition>();
  rt.pi.registerCommand = (name, definition) => {
    commands.set(name, definition);
  };

  const deepen = (await import(
    new URL("../../extensions/learning-os/commands/sources/deepen.ts", import.meta.url).href
  )) as { register(runtime: unknown): void };
  deepen.register(rt);

  const approve = (await import(
    new URL("../../extensions/learning-os/commands/sources/approve-synthesis.ts", import.meta.url).href
  )) as { register(runtime: unknown): void };
  approve.register(rt);

  return commands;
}

async function runCommand(
  commands: Map<string, CommandDefinition>,
  name: string,
  ctx: unknown,
  args: string,
): Promise<void> {
  const command = commands.get(name);
  assert.ok(command, `the ${name} command was registered`);
  await command.handler(args, ctx);
}

function lastMessage(helper: StubHelper): string {
  return helper.notifications.at(-1) ?? "";
}

describe("S-160 runtime — /deepen", () => {
  it("/deepen is refused for a locked target with the reason", async () => {
    await withTempDir(async (dir) => {
      const rt = openRuntime(dir);
      const helper = stubHelper([SYNTHESIS_JSON]);
      try {
        const commands = await commandsFor(rt);
        await runCommand(commands, "deepen", helper.ctx, `--model stub/compare`);
        await runCommand(commands, "deepen", helper.ctx, LOCKED_TARGET_ID);

        assert.equal(helper.calls, 0, "a locked subject never reaches the model");
        assert.equal(lastMessage(helper).includes(LOCKED_TARGET_ID), false);
        assert.match(lastMessage(helper), /bloqueado/);
        assert.match(lastMessage(helper), /fluente|slots/);
        assert.equal(rt.evidence.listSyntheses(LOCKED_TARGET_ID).length, 0, "nothing was stored");
      } finally {
        rt.store.close();
        rt.evidence.close();
      }
    });
  });

  it("every claim keeps the locator of each supporting source", async () => {
    await withTempDir(async (dir) => {
      const rt = openRuntime(dir);
      const helper = stubHelper([SYNTHESIS_JSON]);
      try {
        const commands = await commandsFor(rt);
        await runCommand(commands, "deepen", helper.ctx, `--model stub/compare`);
        await runCommand(commands, "deepen", helper.ctx, TARGET_ID);

        const draft = rt.evidence.listSyntheses(TARGET_ID)[0];
        assert.ok(draft, "the comparative draft was stored");
        assert.equal(draft.version, 1);
        assert.equal(draft.status, "draft");

        const common = draft.statements.find((statement) => statement.text === COMMON_TEXT);
        assert.ok(common, "the claim kept across both sources is stored");
        assert.deepEqual(
          common.evidence.map((reference) => `${reference.sourceId}#${reference.blockId}`),
          [`${BASE_SOURCE}#p1-1`, `${ADDED_SOURCE}#r1`],
          "the claim keeps one pair per supporting source",
        );

        await runCommand(commands, "deepen", helper.ctx, `status ${TARGET_ID}`);
        const status = lastMessage(helper);
        assert.match(status, /p\. 1, §1/, "the base source's locator is shown");
        assert.match(status, /§2/, "the comparison source's locator is shown");
        assert.match(status, new RegExp(COMMON_TEXT.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
        assert.match(status, /added/);
        assert.match(status, /divergence/);
      } finally {
        rt.store.close();
        rt.evidence.close();
      }
    });
  });

  it("a claim with a non-verbatim quote is dropped", async () => {
    await withTempDir(async (dir) => {
      const rt = openRuntime(dir);
      const helper = stubHelper([SYNTHESIS_JSON]);
      try {
        const commands = await commandsFor(rt);
        await runCommand(commands, "deepen", helper.ctx, `--model stub/compare`);
        await runCommand(commands, "deepen", helper.ctx, TARGET_ID);

        const draft = rt.evidence.listSyntheses(TARGET_ID)[0];
        assert.ok(draft, "the draft exists");
        assert.equal(draft.statements.length, 3, "only the claims with verbatim quotes survive");
        assert.equal(
          draft.statements.some((statement) => statement.text === BAD_TEXT),
          false,
          "the invented quote never becomes a claim",
        );
        assert.match(lastMessage(helper), /1 descartadas/);
        assert.match(lastMessage(helper), /quote_not_verbatim/);

        await runCommand(commands, "deepen", helper.ctx, `status ${TARGET_ID}`);
        assert.equal(lastMessage(helper).includes(BAD_TEXT), false, "the status never shows the dropped claim");
      } finally {
        rt.store.close();
        rt.evidence.close();
      }
    });
  });

  it("approving the synthesis fills no slot", async () => {
    await withTempDir(async (dir) => {
      const rt = openRuntime(dir);
      const helper = stubHelper([SYNTHESIS_JSON]);
      try {
        const commands = await commandsFor(rt);
        await runCommand(commands, "deepen", helper.ctx, `--model stub/compare`);
        await runCommand(commands, "deepen", helper.ctx, TARGET_ID);

        const draft = rt.evidence.listSyntheses(TARGET_ID)[0];
        assert.ok(draft, "the draft exists");
        const before = rt.store.filledSlotsByTarget().get(TARGET_ID) ?? [];

        await runCommand(commands, "approve-synthesis", helper.ctx, `${draft.synthesisId} --confirm`);

        const approved = rt.evidence.getSynthesis(draft.synthesisId);
        assert.equal(approved?.status, "approved");
        const after = rt.store.filledSlotsByTarget().get(TARGET_ID) ?? [];
        assert.deepEqual(after, before, "a synthesis is never mastery: approving fills no slot");
        assert.deepEqual(after, ["closed_production", "new_item_execution"]);
      } finally {
        rt.store.close();
        rt.evidence.close();
      }
    });
  });

  it("practice items come only from blocks of the added sources", async () => {
    await withTempDir(async (dir) => {
      const rt = openRuntime(dir);
      const helper = stubHelper([SYNTHESIS_JSON, PRACTICE_JSON]);
      try {
        const commands = await commandsFor(rt);
        await runCommand(commands, "deepen", helper.ctx, `--model stub/compare`);
        await runCommand(commands, "deepen", helper.ctx, TARGET_ID);

        const draft = rt.evidence.listSyntheses(TARGET_ID)[0];
        assert.ok(draft, "the draft exists");
        await runCommand(commands, "approve-synthesis", helper.ctx, `${draft.synthesisId} --confirm`);
        assert.equal(rt.evidence.getSynthesis(draft.synthesisId)?.status, "approved");

        await runCommand(commands, "deepen", helper.ctx, `practice ${TARGET_ID}`);
        assert.equal(helper.calls, 2, "one synthesis call and one practice call");

        const practiceItems = rt.evidence
          .readingItems({ status: "active" })
          .filter((item: ReadingItem) => item.origin === "deepen");
        assert.equal(practiceItems.length, 1, "only the item citing an added block survived");
        const [item] = practiceItems;
        assert.ok(item);
        assert.equal(item.sourceId, ADDED_SOURCE, "the item comes from the added source");
        assert.deepEqual(
          item.citations.map((citation) => citation.blockId),
          ["r1"],
          "the item cites only the cited block of the added source",
        );
        assert.equal(
          practiceItems.some((stored) => stored.sourceId === BASE_SOURCE),
          false,
          "no practice item comes from the studied book",
        );
        assert.match(lastMessage(helper), /2 descartados/);
        assert.match(lastMessage(helper), /fonte fica fechada/);
      } finally {
        rt.store.close();
        rt.evidence.close();
      }
    });
  });
});
