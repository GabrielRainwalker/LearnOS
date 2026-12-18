/**
 * S-246 runtime — the tutor proposes reading blocks per learner (`reading_plan`),
 * the harness validates every proposal, and `study_status` reports the active
 * plan with per-block results.
 *
 * The tool modules, the stores, the harness and the hooks are real; Pi is a
 * small fake that records tool definitions and `tool_call` handlers.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import { Harness } from "../../src/core/controller.ts";
import type { Attempt, ExerciseState, Target } from "../../src/core/types.ts";
import { READING_ID, readingPack } from "../../src/packs/reading/index.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import type { ReadingPlanBlock } from "../../src/state/learner-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

const SOURCE = "livro";
const SENTINEL_PROMPT = "PERGUNTA-SENTINELA-7311";
const SENTINEL_ANSWER = "RESPOSTA-SENTINELA-4412";
const SOURCE_TEXT = "TEXTO-FONTE-SENTINELA-9081";

interface ToolResultLike {
  content?: Array<{ type: string; text?: string }>;
  details?: unknown;
  isError?: boolean;
}

interface ToolDefinition {
  name: string;
  execute(
    id: string,
    params: Record<string, unknown>,
    signal?: undefined,
    onUpdate?: undefined,
    ctx?: unknown,
  ): Promise<ToolResultLike>;
}

type HookHandler = (event: { toolName: string; input?: unknown }, ctx?: unknown) => Promise<unknown> | unknown;

interface FakeRuntime {
  pi: {
    registerTool(definition: ToolDefinition): void;
    registerCommand(name: string, definition: unknown): void;
    on(event: string, handler: HookHandler): void;
    sendUserMessage(text: string): void;
  };
  paths: { dir: string; figuresDir: string; learnerDb: string; catalogDir: string };
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: { harness: Harness; target: Target } | null;
  refreshUi(ctx: unknown): void;
  exploring?: null;
}

interface Fixture {
  rt: FakeRuntime;
  tools: Map<string, ToolDefinition>;
  hooks: Map<string, HookHandler>;
  learnerDb: string;
}

function textOf(result: ToolResultLike): string {
  return (result.content ?? []).map((block) => block.text ?? "").join("\n");
}

function chapter(ord: number, title: string, startPage: number, endPage: number) {
  return { ord, title, startPage, endPage, origin: "manual" as const };
}

function addReadingItem(
  evidence: SqliteEvidenceStore,
  itemId: string,
  chapterOrd: number,
  page: number,
  answer: string,
): void {
  evidence.addReadingItems([
    {
      itemId,
      sourceId: SOURCE,
      chapterOrd,
      kind: "short",
      category: "reconhecer",
      prompt: `${SENTINEL_PROMPT}-${itemId}`,
      key: { kind: "short", answer: `${SENTINEL_ANSWER}-${answer}` },
      citations: [{ blockId: `p${page}-1`, quote: `Trecho da página ${page}` }],
      origin: "ai",
    },
  ]);
}

function seedBook(evidence: SqliteEvidenceStore): void {
  evidence.addSource({
    sourceId: SOURCE,
    hash: "sha256:s246-book",
    role: "primary",
    authority: 1,
    lineage: "independent",
    title: "Biologia Geral",
    pages: 24,
  });
  evidence.addBlocks(SOURCE, [
    { blockId: "p2-1", locator: "p. 2 §1", verbatim: `${SOURCE_TEXT}-2`, extractionConfidence: "high" },
    { blockId: "p6-1", locator: "p. 6 §1", verbatim: `${SOURCE_TEXT}-6`, extractionConfidence: "high" },
    { blockId: "p10-1", locator: "p. 10 §1", verbatim: `${SOURCE_TEXT}-10`, extractionConfidence: "high" },
    { blockId: "p14-1", locator: "p. 14 §1", verbatim: `${SOURCE_TEXT}-14`, extractionConfidence: "high" },
    { blockId: "p18-1", locator: "p. 18 §1", verbatim: `${SOURCE_TEXT}-18`, extractionConfidence: "high" },
    { blockId: "p19-1", locator: "p. 19 §1", verbatim: `${SOURCE_TEXT}-19`, extractionConfidence: "high" },
    { blockId: "p22-1", locator: "p. 22 §1", verbatim: `${SOURCE_TEXT}-22`, extractionConfidence: "high" },
  ]);
  evidence.setChapters(SOURCE, [chapter(1, "Célula", 1, 16), chapter(2, "Tecidos", 17, 24)]);
  addReadingItem(evidence, "c1-r-1", 1, 2, "1");
  addReadingItem(evidence, "c1-r-2", 1, 6, "2");
  addReadingItem(evidence, "c1-r-3", 1, 10, "3");
  addReadingItem(evidence, "c1-r-4", 1, 14, "4");
  addReadingItem(evidence, "c2-r-1", 2, 18, "5");
  addReadingItem(evidence, "c2-r-2", 2, 19, "6");
  addReadingItem(evidence, "c2-r-3", 2, 22, "7");
}

function readingTarget(
  chapterOrd: number,
  blockIndex: number,
  startPage: number,
  endPage: number,
  itemIds: readonly string[],
): Target {
  return {
    targetId: `livro-cap${chapterOrd}-${blockIndex}`,
    statement: "Reconhecer os conceitos do capítulo.",
    domainId: READING_ID,
    domainVersion: readingPack.version,
    retention: "consultar",
    requiredSlots: readingPack.defaultSlots("consultar"),
    hiddenCues: [],
    publicParameters: {
      sourceId: SOURCE,
      chapterOrd,
      category: "reconhecer",
      itemId: itemIds[0] ?? "livro",
      block: { sourceId: SOURCE, chapterOrd, index: blockIndex, startPage, endPage, itemIds, readOnly: false },
    },
  };
}

function recordAttempt(rt: FakeRuntime, target: Target, itemId: string, ok: boolean, index: number): Attempt {
  return {
    attemptId: `a-${index}`,
    targetId: target.targetId,
    sessionId: `attempt-session-${index}`,
    phase: "ClosedAttempt",
    itemId,
    production: "resposta",
    values: { answer: "resposta" },
    sourceVisibility: "hidden",
    hintLevel: "none",
    verification: { ok, fields: [], failedFields: ok ? [] : ["answer"] },
    createdAt: `2026-12-16T12:00:0${index}.000Z`,
  };
}

function saveAttempts(rt: FakeRuntime, target: Target, attempts: readonly Attempt[]): void {
  const state: ExerciseState = {
    sessionId: "attempt-log",
    target,
    phase: "Gate",
    sourceVisibility: "hidden",
    hintLevel: "none",
    currentItem: {
      itemId: attempts[0]?.itemId ?? target.targetId,
      publicParameters: target.publicParameters,
      kind: "original",
    },
    attempts: [...attempts],
    slots: [],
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
  rt.store.save(state);
}

const BLOCKS: readonly ReadingPlanBlock[] = [
  { startPage: 1, endPage: 8, title: null, readOnly: false },
  { startPage: 9, endPage: 16, title: null, readOnly: false },
];

async function withRuntime(run: (fixture: Fixture) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learnos-s246-"));
  const evidence = new SqliteEvidenceStore(join(dir, "evidence.sqlite"));
  const learnerDb = join(dir, "learner.sqlite");
  const store = new SqliteLearnerStore(learnerDb);
  const tools = new Map<string, ToolDefinition>();
  const hooks = new Map<string, HookHandler>();
  const rt: FakeRuntime = {
    pi: {
      registerTool(definition) {
        tools.set(definition.name, definition);
      },
      registerCommand() {},
      on(event, handler) {
        hooks.set(event, handler);
      },
      sendUserMessage() {},
    },
    paths: { dir, figuresDir: join(dir, "figures"), learnerDb, catalogDir: join(dir, "catalog") },
    store,
    evidence,
    session: null,
    refreshUi() {},
  };
  const loadTool = async (file: string): Promise<void> => {
    const url = new URL(`../../extensions/learning-os/tools/${file}`, import.meta.url).href;
    const module = (await import(url)) as { register(rt: unknown): void };
    module.register(rt);
  };
  await loadTool("reading-plan.ts");
  await loadTool("study-status.ts");
  const hooksUrl = new URL("../../extensions/learning-os/hooks.ts", import.meta.url).href;
  const hooksModule = (await import(hooksUrl)) as { register(rt: unknown): void };
  hooksModule.register(rt);
  seedBook(evidence);
  try {
    await run({ rt, tools, hooks, learnerDb });
  } finally {
    store.close();
    evidence.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

function readPlanRows(
  learnerDb: string,
): Array<{ version: number; status: string; origin: string; refusal: string[] | null }> {
  const db = new DatabaseSync(learnerDb, { readOnly: true });
  try {
    const rows = db
      .prepare(
        "SELECT version, status, origin, refusal_json FROM reading_plans WHERE source_id = ? AND chapter_ord = 1 ORDER BY version",
      )
      .all(SOURCE) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      version: Number(row["version"]),
      status: String(row["status"]),
      origin: String(row["origin"]),
      refusal:
        row["refusal_json"] === null || row["refusal_json"] === undefined
          ? null
          : (JSON.parse(String(row["refusal_json"])) as string[]),
    }));
  } finally {
    db.close();
  }
}

describe("S-246 runtime — reading_plan tool and study_status", () => {
  it("a valid plan from the tutor supersedes the automatic one and keeps the reason", async () => {
    await withRuntime(async ({ rt, tools }) => {
      const target = readingTarget(1, 0, 1, 8, ["c1-r-1", "c1-r-2"]);
      const harness = Harness.begin(readingPack, rt.store, "s246-session-1", target);
      harness.openReading();
      rt.session = { harness, target };
      rt.store.recordReadingPlan({ sourceId: SOURCE, chapterOrd: 1, origin: "auto", blocks: BLOCKS });

      const planTool = tools.get("reading_plan");
      assert.ok(planTool, "reading_plan is registered");
      const reason = "Blocos menores porque os erros se repetiram.";
      const result = await planTool.execute("call-valid", {
        sourceId: SOURCE,
        chapterOrd: 1,
        reason,
        blocks: [
          { startPage: 1, endPage: 4, title: "Célula", readOnly: false },
          { startPage: 5, endPage: 8, title: null, readOnly: false },
          { startPage: 9, endPage: 16, title: null, readOnly: false },
        ],
      });
      const text = textOf(result);
      assert.match(text, /^ACCEPTED/);

      const active = rt.store.activeReadingPlan(SOURCE, 1);
      assert.ok(active);
      assert.equal(active.version, 2, "the tutor plan supersedes the automatic one");
      assert.equal(active.origin, "tutor");
      assert.equal(active.reason, reason);
      assert.deepEqual(active.blocks, [
        { startPage: 1, endPage: 4, title: "Célula", readOnly: false },
        { startPage: 5, endPage: 8, title: null, readOnly: false },
        { startPage: 9, endPage: 16, title: null, readOnly: false },
      ]);
      assert.deepEqual(
        readPlanRows(rt.paths.learnerDb).map((row) => [row.version, row.status, row.origin]),
        [
          [1, "superseded", "auto"],
          [2, "active", "tutor"],
        ],
      );
      const serialized = JSON.stringify(result);
      assert.equal(serialized.includes(SENTINEL_PROMPT), false, "no prompt reaches the tool result");
      assert.equal(serialized.includes(SENTINEL_ANSWER), false, "no key reaches the tool result");
      assert.equal(serialized.includes(SOURCE_TEXT), false, "no source text reaches the tool result");
    });
  });

  it("an invalid plan is refused with the validator's reasons and the active plan stays", async () => {
    await withRuntime(async ({ rt, tools }) => {
      const target = readingTarget(1, 0, 1, 8, ["c1-r-1", "c1-r-2"]);
      const harness = Harness.begin(readingPack, rt.store, "s246-session-2", target);
      harness.openReading();
      rt.session = { harness, target };
      const active = rt.store.recordReadingPlan({ sourceId: SOURCE, chapterOrd: 1, origin: "auto", blocks: BLOCKS });

      const planTool = tools.get("reading_plan");
      assert.ok(planTool);
      const result = await planTool.execute("call-invalid", {
        sourceId: SOURCE,
        chapterOrd: 1,
        reason: "Um bloco muito longo para o capítulo.",
        blocks: [{ startPage: 1, endPage: 16, title: null, readOnly: false }],
      });
      const text = textOf(result);
      assert.match(text, /^REJECTED/);
      assert.match(text, /spans 16 pages, more than the maximum of 12/);

      const still = rt.store.activeReadingPlan(SOURCE, 1);
      assert.ok(still);
      assert.equal(still.version, active.version, "the active plan is untouched");
      assert.deepEqual(still.blocks, active.blocks);

      const rows = readPlanRows(rt.paths.learnerDb);
      assert.equal(rows.length, 2, "the refused proposal is stored");
      const refused = rows[1];
      assert.ok(refused);
      assert.equal(refused.status, "refused");
      assert.equal(refused.origin, "tutor");
      assert.ok(refused.refusal?.some((reason) => /spans 16 pages/.test(reason)));
    });
  });

  it("fromBlock replaces only the remaining blocks", async () => {
    await withRuntime(async ({ rt, tools }) => {
      const target = readingTarget(1, 0, 1, 4, ["c1-r-1"]);
      const harness = Harness.begin(readingPack, rt.store, "s246-session-3", target);
      harness.openReading();
      rt.session = { harness, target };
      const original: ReadingPlanBlock[] = [
        { startPage: 1, endPage: 4, title: "Bloco um", readOnly: false },
        { startPage: 5, endPage: 8, title: "Bloco dois", readOnly: false },
        { startPage: 9, endPage: 16, title: "Bloco três", readOnly: false },
      ];
      rt.store.recordReadingPlan({ sourceId: SOURCE, chapterOrd: 1, origin: "auto", blocks: original });

      const planTool = tools.get("reading_plan");
      assert.ok(planTool);
      const result = await planTool.execute("call-from-block", {
        sourceId: SOURCE,
        chapterOrd: 1,
        fromBlock: 3,
        reason: "Depois dos erros, o último trecho vira dois blocos.",
        blocks: [
          original[0],
          original[1],
          { startPage: 9, endPage: 12, title: "Bloco três A", readOnly: false },
          { startPage: 13, endPage: 16, title: "Bloco três B", readOnly: false },
        ],
      });
      assert.match(textOf(result), /^ACCEPTED/);
      const active = rt.store.activeReadingPlan(SOURCE, 1);
      assert.ok(active);
      assert.equal(active.origin, "tutor");
      assert.deepEqual(active.blocks, [
        original[0],
        original[1],
        { startPage: 9, endPage: 12, title: "Bloco três A", readOnly: false },
        { startPage: 13, endPage: 16, title: "Bloco três B", readOnly: false },
      ]);

      const changedPrefix = await planTool.execute("call-bad-prefix", {
        sourceId: SOURCE,
        chapterOrd: 1,
        fromBlock: 2,
        reason: "Tento mudar um bloco já feito.",
        blocks: [
          { startPage: 1, endPage: 3, title: "Mudado", readOnly: false },
          { startPage: 4, endPage: 8, title: "Bloco dois", readOnly: false },
          { startPage: 9, endPage: 16, title: "Bloco três", readOnly: false },
        ],
      });
      assert.match(textOf(changedPrefix), /^REJECTED/);
      assert.equal(rt.store.activeReadingPlan(SOURCE, 1)?.version, active.version);
    });
  });

  it("the tool is refused outside a bound reading chapter and while the source is hidden", async () => {
    await withRuntime(async ({ rt, tools, hooks }) => {
      const planTool = tools.get("reading_plan");
      assert.ok(planTool);
      const proposal = {
        sourceId: SOURCE,
        chapterOrd: 1,
        reason: "Um plano novo.",
        blocks: BLOCKS,
      };

      assert.match(textOf(await planTool.execute("call-no-session", proposal)), /^REJECTED/);

      const wrongChapter = readingTarget(2, 0, 17, 20, ["c2-r-1"]);
      const wrongHarness = Harness.begin(readingPack, rt.store, "s246-wrong-chapter", wrongChapter);
      wrongHarness.openReading();
      rt.session = { harness: wrongHarness, target: wrongChapter };
      assert.match(textOf(await planTool.execute("call-wrong-chapter", proposal)), /^REJECTED/);

      const target = readingTarget(1, 0, 1, 8, ["c1-r-1", "c1-r-2"]);
      const harness = Harness.begin(readingPack, rt.store, "s246-hidden", target);
      harness.closeSource();
      rt.session = { harness, target };
      assert.equal(harness.snapshot().sourceVisibility, "hidden");
      assert.match(textOf(await planTool.execute("call-hidden", proposal)), /^REJECTED/);

      const hook = hooks.get("tool_call");
      assert.ok(hook, "the tool_call hook is registered");
      const blocked = await hook({ toolName: "reading_plan", input: proposal }, undefined);
      assert.deepEqual(blocked, {
        block: true,
        reason:
          "Learning_OS: source is closed (phase ClosedAttempt); 'reading_plan' is not available until the attempt is diagnosed.",
      });
    });
  });

  it("study_status shows the active plan and per-block results without prompts or keys", async () => {
    await withRuntime(async ({ rt, tools }) => {
      rt.store.recordReadingPlan({
        sourceId: SOURCE,
        chapterOrd: 1,
        origin: "auto",
        blocks: [
          { startPage: 1, endPage: 8, title: "Célula I", readOnly: false },
          { startPage: 9, endPage: 16, title: "Célula II", readOnly: false },
        ],
      });
      rt.store.recordReadingPlan({
        sourceId: SOURCE,
        chapterOrd: 2,
        origin: "tutor",
        reason: "Blocos curtos depois dos erros.",
        blocks: [
          { startPage: 17, endPage: 20, title: "Tecidos I", readOnly: false },
          { startPage: 21, endPage: 24, title: "Tecidos II", readOnly: false },
        ],
      });
      const target = readingTarget(2, 1, 21, 24, ["c2-r-3"]);
      const harness = Harness.begin(readingPack, rt.store, "s246-status", target);
      harness.openReading();
      rt.session = { harness, target };

      const attempts: Attempt[] = [
        recordAttempt(rt, target, "c1-r-1", true, 1),
        recordAttempt(rt, target, "c1-r-2", false, 2),
        recordAttempt(rt, target, "c1-r-3", true, 3),
        recordAttempt(rt, target, "c1-r-4", true, 4),
        recordAttempt(rt, target, "c2-r-1", true, 5),
        recordAttempt(rt, target, "c2-r-2", false, 6),
      ];
      saveAttempts(rt, target, attempts);

      const statusTool = tools.get("study_status");
      assert.ok(statusTool, "study_status is registered");
      const result = await statusTool.execute("call-status", {});
      const view = result.details as {
        readingPlan: {
          sourceId: string;
          chapterOrd: number;
          origin: string;
          reason: string | null;
          blocks: Array<{ index: number; state: string; correct: number; wrong: number }>;
          finished: Array<{ chapterOrd: number; blockIndex: number; correct: number; wrong: number }>;
          previous: { chapterOrd: number; blocks: Array<{ index: number; state: string }> } | null;
        };
      };
      const plan = view.readingPlan;
      assert.ok(plan, "study_status includes readingPlan");
      assert.equal(plan.sourceId, SOURCE);
      assert.equal(plan.chapterOrd, 2);
      assert.equal(plan.origin, "tutor");
      assert.equal(plan.reason, "Blocos curtos depois dos erros.");
      assert.deepEqual(
        plan.blocks.map((block) => [block.index, block.state]),
        [
          [0, "done"],
          [1, "current"],
        ],
      );
      const currentBlock = plan.blocks.find((block) => block.index === 0);
      assert.equal(currentBlock?.correct, 1);
      assert.equal(currentBlock?.wrong, 1);

      const finished = (chapterOrd: number, blockIndex: number) =>
        plan.finished.find((entry) => entry.chapterOrd === chapterOrd && entry.blockIndex === blockIndex);
      assert.deepEqual(finished(2, 0), { chapterOrd: 2, blockIndex: 0, correct: 1, wrong: 1 });
      assert.deepEqual(finished(1, 0), { chapterOrd: 1, blockIndex: 0, correct: 1, wrong: 1 });
      assert.deepEqual(finished(1, 1), { chapterOrd: 1, blockIndex: 1, correct: 2, wrong: 0 });
      assert.equal(plan.previous?.chapterOrd, 1);
      assert.equal(
        plan.previous?.blocks.every((block) => block.state === "done"),
        true,
      );

      const serialized = JSON.stringify(plan);
      assert.equal(serialized.includes(SENTINEL_PROMPT), false, "no prompt in readingPlan");
      assert.equal(serialized.includes(SENTINEL_ANSWER), false, "no key in readingPlan");
      assert.equal(serialized.includes(SOURCE_TEXT), false, "no source text in readingPlan");
    });
  });
});
