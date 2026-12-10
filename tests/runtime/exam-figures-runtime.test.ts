/**
 * S-124 runtime — figures in a bank question (ADR-014).
 *
 * `/bank import` copies the figures next to the bank file into the profile,
 * `/exam` lists them under the question prompt, `/figure` opens only the current
 * question's figures while the simulation keeps the source closed, and handing
 * the exam in deletes the exported copies. The command modules, SQLite, the
 * harness and the system opener (a recording `.mjs` fixture via
 * `LEARNING_OS_FIGURE_OPENER`, run through `process.execPath`) are real; Pi is
 * the same small fake the other command runtime tests use.
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { cleanupExports } from "../../extensions/learning-os/figure-exports.ts";
import type { Harness } from "../../src/core/controller.ts";
import { drawQuestions, readExamParameters } from "../../src/core/exam.ts";
import type { Target } from "../../src/core/types.ts";
import type { QuestionMeta, SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteEvidenceStore as EvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

const FIXTURE = fileURLToPath(new URL("../fixtures/banks/figures/banco-figuras.json", import.meta.url));
const BANK_ID = "banco-figuras";
const OPENED_RECORD = "LEARNING_OS_FIGURE_OPENER_RECORD";

interface CommandDefinition {
  description?: string;
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

type HookHandler = (event: unknown, ctx: unknown) => Promise<unknown> | unknown;

interface Paths {
  figuresDir: string;
}

interface FakeRuntime {
  pi: {
    registerCommand(name: string, definition: CommandDefinition): void;
    on(event: string, handler: HookHandler): void;
    sendUserMessage(text: string): void;
  };
  paths: Paths;
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: { harness: Harness; target: Target } | null;
  refreshUi(ctx: unknown): void;
}

interface RegisterModule {
  register(rt: FakeRuntime): void;
}

interface CapturedUi {
  ctx: unknown;
  notifications: string[];
}

const savedOpener = process.env["LEARNING_OS_FIGURE_OPENER"];
const savedRecord = process.env[OPENED_RECORD];

afterEach(() => {
  if (savedOpener === undefined) delete process.env["LEARNING_OS_FIGURE_OPENER"];
  else process.env["LEARNING_OS_FIGURE_OPENER"] = savedOpener;
  if (savedRecord === undefined) delete process.env[OPENED_RECORD];
  else process.env[OPENED_RECORD] = savedRecord;
});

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

async function loadModule<T>(path: string): Promise<T> {
  const url = new URL(`../../extensions/learning-os/${path}`, import.meta.url).href;
  return (await import(url)) as T;
}

interface RuntimeContext {
  dir: string;
  figuresDir: string;
  rt: FakeRuntime;
  commands: Map<string, CommandDefinition>;
  ui: CapturedUi;
  recordFile: string;
}

async function withRuntime(run: (context: RuntimeContext) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learnos-s124-runtime-"));
  const figuresDir = join(dir, "figures");
  const commands = new Map<string, CommandDefinition>();
  const learner = new SqliteLearnerStore(":memory:");
  const evidence = new EvidenceStore(":memory:");
  const rt: FakeRuntime = {
    pi: {
      registerCommand(name, definition) {
        commands.set(name, definition);
      },
      on() {},
      sendUserMessage: () => {},
    },
    paths: { figuresDir },
    store: learner,
    evidence,
    session: null,
    refreshUi: () => {},
  };

  const ui = captureUi();
  const recordFile = join(dir, "opened.txt");
  // S-193 — a `.mjs` fixture, run by `openerFor` through `process.execPath`.
  const opener = fileURLToPath(new URL("../fixtures/fake-opener.mjs", import.meta.url));
  process.env["LEARNING_OS_FIGURE_OPENER"] = opener;
  process.env[OPENED_RECORD] = recordFile;

  (await loadModule<RegisterModule>("commands/sources/bank.ts")).register(rt);
  (await loadModule<RegisterModule>("commands/sources/figure.ts")).register(rt);
  (await loadModule<RegisterModule>("commands/adaptive/exam.ts")).register(rt);

  try {
    await run({ dir, figuresDir, rt, commands, ui, recordFile });
  } finally {
    cleanupExports(figuresDir);
    learner.close();
    evidence.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

function command(commands: Map<string, CommandDefinition>, name: string): CommandDefinition {
  const definition = commands.get(name);
  assert.ok(definition, `/${name} is registered`);
  return definition;
}

function attachedSession(rt: FakeRuntime): { harness: Harness; target: Target } {
  const session = rt.session as { harness: Harness; target: Target } | null;
  assert.ok(session, "an exercise is attached");
  return session;
}

/** The questions of the running exam, in the exact draw order. */
function examOrder(rt: FakeRuntime): QuestionMeta[] {
  const session = attachedSession(rt);
  const parameters = readExamParameters(session.target.publicParameters);
  assert.ok(parameters, "the target carries the exam parameters");
  const all = rt.evidence.listQuestions(parameters.bankId);
  const ids = drawQuestions(all, parameters.n, parameters.seed, {
    allowGenerated: parameters.allowGenerated,
    ...(parameters.skills === undefined ? {} : { skills: parameters.skills }),
  });
  const byId = new Map(all.map((question) => [question.questionId, question]));
  return ids.flatMap((questionId) => {
    const question = byId.get(questionId);
    return question === undefined ? [] : [question];
  });
}

function firstFigure(rt: FakeRuntime, question: QuestionMeta): string {
  const figure = rt.evidence.questionFigures(question.questionId)[0];
  assert.ok(figure, `question '${question.questionId}' has a figure`);
  return figure.assetId;
}

async function waitForFile(path: string, timeoutMs = 3000): Promise<string | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    // The file can exist before the opener has written to it: wait for content.
    if (existsSync(path) && readFileSync(path, "utf8") !== "") return readFileSync(path, "utf8");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return null;
}

async function importFixture(context: RuntimeContext): Promise<void> {
  await command(context.commands, "bank").handler(`import "${FIXTURE}"`, context.ui.ctx);
  assert.match(context.ui.notifications.at(-1) ?? "", /banco 'banco-figuras' importado/);
  assert.match(context.ui.notifications.at(-1) ?? "", /2 figura\(s\)/);
}

/** Starts the exam and closes the source, as the first answer would. */
async function startClosedExam(context: RuntimeContext): Promise<void> {
  await importFixture(context);
  await command(context.commands, "exam").handler(`${BANK_ID} --n 2 --min 30`, context.ui.ctx);
  const session = attachedSession(context.rt);
  session.harness.closeSource();
  assert.equal(session.harness.snapshot().sourceVisibility, "hidden");
}

describe("S-124 runtime — exam figures", () => {
  it("the question prompt lists /figure ids and /figure opens the current question's figure", async () => {
    await withRuntime(async (context) => {
      await importFixture(context);
      await command(context.commands, "exam").handler(`${BANK_ID} --n 2 --min 30`, context.ui.ctx);

      const order = examOrder(context.rt);
      assert.equal(order.length, 2);
      const current = order[0];
      assert.ok(current);
      const figureId = firstFigure(context.rt, current);

      const prompt = context.ui.notifications.at(-1) ?? "";
      assert.match(prompt, new RegExp(`Figura: /figure ${figureId.replaceAll("-", "\\-")}`));
      assert.equal(context.rt.evidence.questionFigures(current.questionId).length, 1);

      // The exam starts with the source visible; closing it must not hide the
      // figure of the question in front of the learner.
      attachedSession(context.rt).harness.closeSource();
      await command(context.commands, "figure").handler(figureId, context.ui.ctx);

      const opened = join(context.figuresDir, ".open", `${figureId}.png`);
      assert.ok(existsSync(opened), "the current question's figure was exported");
      assert.equal(await waitForFile(context.recordFile), opened, "the system opener received the exported copy");
      const locator = context.rt.evidence.getAsset(figureId)?.locator;
      assert.ok(locator, "the opened figure carries its locator");
      assert.match(context.ui.notifications.at(-1) ?? "", new RegExp(`figura original da fonte · ${locator}`));
    });
  });

  it("/figure for another question's figure is refused during the simulation", async () => {
    await withRuntime(async (context) => {
      await startClosedExam(context);
      const order = examOrder(context.rt);
      const first = order[0];
      const second = order[1];
      assert.ok(first);
      assert.ok(second);

      const currentFigure = firstFigure(context.rt, first);
      assert.notEqual(currentFigure, firstFigure(context.rt, second), "each question has its own figure");
      await command(context.commands, "figure").handler(firstFigure(context.rt, second), context.ui.ctx);

      assert.match(context.ui.notifications.at(-1) ?? "", /só as figuras da questão atual/);
      assert.equal(existsSync(join(context.figuresDir, ".open")), false, "nothing was copied");
      assert.equal(existsSync(context.recordFile), false, "nothing was opened");
      assert.ok(existsSync(join(context.figuresDir, "banks", BANK_ID)), "the original copies stay in the bank folder");
    });
  });

  it("submission deletes exported figure copies", async () => {
    await withRuntime(async (context) => {
      await startClosedExam(context);
      const current = examOrder(context.rt)[0];
      assert.ok(current);
      const figureId = firstFigure(context.rt, current);

      await command(context.commands, "figure").handler(figureId, context.ui.ctx);
      const opened = join(context.figuresDir, ".open", `${figureId}.png`);
      assert.ok(existsSync(opened), "the stimulus figure was exported during the simulation");
      assert.equal(await waitForFile(context.recordFile), opened, "the system opener received the exported copy");

      await command(context.commands, "exam").handler("submit", context.ui.ctx);

      assert.ok(attachedSession(context.rt).harness.snapshot().submittedAt, "the simulation was submitted");
      assert.equal(existsSync(join(context.figuresDir, ".open")), false, "every exported copy is gone");
      assert.ok(existsSync(join(context.figuresDir, "banks", BANK_ID)), "the copied original stays after submission");
    });
  });
});
