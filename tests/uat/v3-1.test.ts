/**
 * S-135 — V3.1 in `uat:auto`: the bank builder, the profile simulation, the
 * web simulation card, the saved API key and the approved book figure.
 *
 * The extension commands, the harness, the SQLite stores and the web server are
 * real; Pi and the model are scripted. The fixtures are the S-125 ENADE profile,
 * the S-126 exam page text and the S-127 gabarito, so this file proves the user
 * journey without a live model or a real PDF from the learner.
 */
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { Harness } from "../../src/core/controller.ts";
import { drawQuestions, readExamParameters } from "../../src/core/exam.ts";
import { figureVisible } from "../../src/core/policy.ts";
import type { TutorTurnWithStimulus } from "../../src/core/tutor-turn.ts";
import type { Target } from "../../src/core/types.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";
import {
  type FigureAssetInput,
  type QuestionBankInput,
  type QuestionMeta,
  SqliteEvidenceStore,
} from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { ensureProfile, type ProfilePaths, profilePaths, setActiveProfile } from "../../src/state/profiles.ts";
import { type RunningWebServer, startWebServer } from "../../web/server.ts";
import { writePdf } from "../fixtures/pdf/make-pdf.ts";

const SENTINEL_ANSWER = "GABARITO-SENTINELA-8271";
const SENTINELA_FICTICIA = "GABARITO-SENTINELA-8271";
const DISCURSIVE_ANSWER = "O pico alarga porque o cristalito tem tamanho finito.";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2ZQAAAABJRU5ErkJggg==",
  "base64",
);

interface DataPaths {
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

type HookHandler = (event: unknown, ctx: unknown) => Promise<unknown> | unknown;

interface FakeRuntime {
  pi: {
    registerCommand(name: string, definition: CommandDefinition): void;
    on(event: string, handler: HookHandler): void;
    sendUserMessage(text: string): void;
  };
  paths: DataPaths;
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: { harness: Harness; target: Target } | null;
  exploring?: { since: string; topic?: string } | null;
  refreshUi(ctx: unknown): void;
}

interface StoresModule {
  resolveDataPaths(env: Record<string, string | undefined>): DataPaths;
  openStores(paths: DataPaths): { store: SqliteLearnerStore; evidence: SqliteEvidenceStore };
}

interface SourcesModule {
  registerSourcesCommands?(rt: FakeRuntime): void;
}

interface AdaptiveModule {
  registerAdaptiveCommands?(rt: FakeRuntime): void;
}

interface RegisterModule {
  register(rt: FakeRuntime): void;
}

interface CapturedUi {
  ctx: unknown;
  notifications: string[];
}

interface RuntimeHandles {
  dir: string;
  rt: FakeRuntime;
  paths: DataPaths;
  commands: Map<string, CommandDefinition>;
  handlers: Map<string, HookHandler[]>;
  notifications: string[];
  ctx: unknown;
  close(): void;
}

interface ScriptedModel {
  model: Record<string, unknown>;
  registry: {
    find(provider: string, modelId: string): unknown;
    complete(model: unknown, context: unknown): Promise<unknown>;
  };
  calls(): number;
}

async function loadModule<T>(path: string): Promise<T> {
  const url = new URL(`../../extensions/learning-os/${path}`, import.meta.url).href;
  return (await import(url)) as T;
}

function modelReply(model: Record<string, unknown>, text: string): Record<string, unknown> {
  return {
    role: "assistant",
    api: model.api,
    provider: model.provider,
    model: model.id,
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
}

function scriptedModel(responses: readonly string[]): ScriptedModel {
  const model = {
    provider: "stub",
    id: "helper",
    api: "stub-helper",
    name: "Stub helper",
    cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
  };
  let calls = 0;
  return {
    model,
    registry: {
      find(provider: string, modelId: string) {
        return provider === model.provider && modelId === model.id ? model : undefined;
      },
      async complete() {
        const text = responses[Math.min(calls, responses.length - 1)] ?? "";
        calls += 1;
        return modelReply(model, text);
      },
    },
    calls: () => calls,
  };
}

function makeCtx(
  notifications: string[],
  options: { model?: Record<string, unknown>; registry?: ScriptedModel["registry"] } = {},
): CapturedUi {
  const ctx = {
    hasUI: true,
    cwd: process.cwd(),
    ...(options.model === undefined ? {} : { model: options.model }),
    ui: {
      setStatus: () => {},
      setWidget: () => {},
      notify: (message: string) => {
        notifications.push(message);
      },
      confirm: async () => true,
    },
    modelRegistry: options.registry ?? {
      find: () => undefined,
      async complete() {
        throw new Error("no model scripted");
      },
    },
  };
  return { ctx, notifications };
}

async function openRuntime(dataDir?: string): Promise<RuntimeHandles> {
  const dir = dataDir ?? mkdtempSync(join(tmpdir(), "learning-os-s135-"));
  const stores = await loadModule<StoresModule>("stores.ts");
  const paths = stores.resolveDataPaths({
    LEARNING_OS_DATA_DIR: dir,
    LEARNING_OS_PROFILE_DIR: dir,
  });
  const handles = stores.openStores(paths);

  const commands = new Map<string, CommandDefinition>();
  const handlers = new Map<string, HookHandler[]>();
  const rt: FakeRuntime = {
    pi: {
      registerCommand(name, definition) {
        commands.set(name, definition);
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

  (await loadModule<RegisterModule>("hooks.ts")).register(rt);
  (await loadModule<RegisterModule>("commands/study-resume.ts")).register(rt);
  (await loadModule<SourcesModule>("commands/sources/index.ts")).registerSourcesCommands?.(rt);
  (await loadModule<AdaptiveModule>("commands/adaptive/index.ts")).registerAdaptiveCommands?.(rt);
  const notifications: string[] = [];
  const captured = makeCtx(notifications);

  return {
    dir,
    rt,
    paths,
    commands,
    handlers,
    notifications,
    ctx: captured.ctx,
    close() {
      handles.store.close();
      handles.evidence.close();
    },
  };
}

function command(commands: Map<string, CommandDefinition>, name: string): CommandDefinition {
  const definition = commands.get(name);
  assert.ok(definition, `/${name} is registered`);
  return definition;
}

/** Runs every `input` handler in registration order, as Pi chains them. */
async function submitText(handlers: Map<string, HookHandler[]>, text: string, ctx: unknown): Promise<string | null> {
  let current = text;
  for (const handler of handlers.get("input") ?? []) {
    const result = (await handler({ text: current }, ctx)) as { action?: string; text?: string } | undefined;
    if (result?.action === "handled") return null;
    if (result?.action === "transform") current = result.text ?? current;
  }
  return current;
}

async function runHook(
  handlers: Map<string, HookHandler[]>,
  event: string,
  payload: unknown,
  ctx?: unknown,
): Promise<void> {
  for (const handler of handlers.get(event) ?? []) await handler(payload, ctx);
}

/** The questions of the running exam, in the exact draw order. */
function examOrder(rt: FakeRuntime): QuestionMeta[] {
  const session = rt.session;
  assert.ok(session, "an exam session is attached");
  const parameters = readExamParameters(session.target.publicParameters);
  assert.ok(parameters, "the target carries the exam parameters");
  const all = rt.evidence.listQuestions(parameters.bankId);
  const ids = drawQuestions(
    all,
    parameters.n,
    parameters.seed,
    parameters.skills === undefined
      ? { allowGenerated: parameters.allowGenerated }
      : { skills: parameters.skills, allowGenerated: parameters.allowGenerated },
  );
  const byId = new Map(all.map((question) => [question.questionId, question]));
  return ids.flatMap((questionId) => {
    const question = byId.get(questionId);
    return question === undefined ? [] : [question];
  });
}

const EXAM_BANK: QuestionBankInput = {
  bankId: "concurso-135",
  origin: "official",
  board: "CEBRASPE",
  year: 2026,
  questions: [
    {
      questionId: "q-135-a",
      statement: "Qual é o espaçamento interplanar de (111)?",
      kind: "multiple_choice",
      options: ["0,2087 nm", "0,1808 nm", "0,1500 nm", "0,1200 nm", "0,1000 nm"],
      key: "A",
      skills: ["dhkl-cubic"],
    },
    {
      questionId: "q-135-b",
      statement: "Qual é o ângulo de Bragg para a reflexão (111)?",
      kind: "multiple_choice",
      options: ["21,68°", "31,00°", "41,36°", "51,00°", "61,20°"],
      key: "B",
      skills: ["bragg-law"],
    },
  ],
};

describe("S-135 — V3.1 in uat:auto", () => {
  it("21.1 an interrupted simulation resumes and its result reaches history and progress", async () => {
    const first = await openRuntime();
    let sessionId = "";
    let deadlineAt: string | null | undefined = null;
    let order: QuestionMeta[] = [];
    try {
      first.rt.evidence.addBank(EXAM_BANK);
      await command(first.commands, "exam").handler("concurso-135 --n 2 --min 30", first.ctx);
      const session = first.rt.session;
      assert.ok(session, "the simulation started");
      const started = session.harness.snapshot();
      sessionId = started.sessionId;
      deadlineAt = started.deadlineAt;
      order = examOrder(first.rt);
      assert.equal(order.length, 2);

      const firstAnswer = order[0]?.questionId === "q-135-a" ? "A" : "B";
      assert.equal(await submitText(first.handlers, firstAnswer, first.ctx), "[resposta registrada]");
      assert.equal(session.harness.snapshot().attempts.length, 1, "the first answer survived the close");
    } finally {
      first.close();
    }

    const second = await openRuntime(first.dir);
    try {
      await runHook(second.handlers, "session_start", {}, second.ctx);

      const resumed = second.rt.session;
      assert.ok(resumed, "the simulation came back after the restart");
      const snapshot = resumed.harness.snapshot();
      assert.equal(snapshot.sessionId, sessionId, "the same stored session is restored");
      assert.equal(snapshot.attempts.length, 1, "the recorded answer is still there");
      assert.equal(snapshot.deadlineAt, deadlineAt, "the clock kept running");
      assert.deepEqual(
        examOrder(second.rt).map((question) => question.questionId),
        order.map((question) => question.questionId),
        "the same draw comes back",
      );
      assert.ok(
        second.notifications.some((message) => message.includes("simulado retomado")),
        "the learner sees the simulation was resumed",
      );

      const secondAnswer = order[1]?.questionId === "q-135-a" ? "A" : "B";
      assert.equal(await submitText(second.handlers, secondAnswer, second.ctx), "[resposta registrada]");
      await command(second.commands, "exam").handler("submit", second.ctx);

      const summary = second.rt.store.listExamResults()[0];
      assert.ok(summary, "the submitted simulation left a durable row");
      const stored = second.rt.store.getExamResult(summary.examId);
      assert.ok(stored);
      assert.equal(stored.correct, 2, "both answers were scored after the restart");
      assert.equal(stored.pending, 0);

      await command(second.commands, "exam").handler("history", second.ctx);
      const history = second.notifications.at(-1) ?? "";
      assert.match(history, /concurso-135 · 2\/2 · pendentes: 0/);

      await command(second.commands, "progress").handler("", second.ctx);
      const progress = second.notifications.at(-1) ?? "";
      assert.match(progress, /Desempenho em simulados por habilidade/);
      assert.match(progress, /concurso-135 · 1 simulado · último 2\/2/);
    } finally {
      second.close();
      rmSync(first.dir, { recursive: true, force: true });
    }
  });

  it("21.2 regrade grades a pending discursive answer", async () => {
    const runtime = await openRuntime();
    try {
      const scores = {
        rubricId: "rub-135",
        scores: [{ criterionId: "conteudo", score: 2, justification: "Explica o efeito do tamanho finito." }],
      };
      const helper = scriptedModel([JSON.stringify(scores)]);
      runtime.rt.evidence.addBank({
        bankId: "discursiva-135",
        origin: "official",
        board: "CEBRASPE",
        year: 2026,
        notice: { title: "Edital 135/2026", rubricIds: ["rub-135"] },
        rubrics: [
          {
            rubricId: "rub-135",
            official: false,
            criteria: [
              {
                id: "conteudo",
                title: "Conteúdo",
                levels: [
                  { score: 0, descriptor: "Não aborda o tema." },
                  { score: 2, descriptor: "Aborda o tema com precisão." },
                ],
              },
            ],
          },
        ],
        questions: [
          {
            questionId: "q-135-disc",
            statement: "Explique o alargamento do pico pelo tamanho de cristalito.",
            kind: "discursive",
            rubricId: "rub-135",
            skills: ["writing"],
          },
        ],
      });

      // At submission there is no helper model and no current model: the answer stays pending.
      const withoutModel = makeCtx(runtime.notifications);
      await command(runtime.commands, "exam").handler(
        "discursiva-135 --kind discursiva --n 1 --min 30",
        withoutModel.ctx,
      );
      assert.equal(await submitText(runtime.handlers, DISCURSIVE_ANSWER, withoutModel.ctx), "[resposta registrada]");
      await command(runtime.commands, "exam").handler("submit", withoutModel.ctx);
      const summary = runtime.rt.store.listExamResults()[0];
      assert.ok(summary);
      let stored = runtime.rt.store.getExamResult(summary.examId);
      assert.ok(stored);
      assert.equal(stored.pending, 1, "the discursive answer is pending");
      assert.equal(helper.calls(), 0, "no model was called at submission");

      // Regrade uses the current (default) model, exactly as S-122 defines.
      const withModel = makeCtx(runtime.notifications, { model: helper.model, registry: helper.registry });
      await command(runtime.commands, "exam").handler("regrade last", withModel.ctx);
      stored = runtime.rt.store.getExamResult(summary.examId);
      assert.ok(stored);
      assert.equal(stored.pending, 0, "the stored result no longer has pending items");
      const graded = stored.items.find((item) => item.questionId === "q-135-disc");
      assert.equal(graded?.outcome, "graded");
      assert.equal(graded?.rubricScore, 2);
      assert.equal(helper.calls(), 1, "regrade made exactly one rubric call with the default model");
      assert.match(runtime.notifications.at(-1) ?? "", /q-135-disc: 2\/2 \(formativa\)/);
    } finally {
      runtime.close();
      rmSync(runtime.dir, { recursive: true, force: true });
    }
  });

  it("21.3 a built bank takes keys only from the gabarito and exposes none", async () => {
    const runtime = await openRuntime();
    try {
      runtime.rt.store.setBudgetLimits({ sessionUsd: 50, monthUsd: 50 });
      const prova = join(runtime.dir, "prova-135.pdf");
      // The minimal PDF writer only carries Latin-1; transliteration keeps the
      // fixture's wording while Poppler returns readable text.
      const pageText = asciiFixture(
        readFileSync(new URL("../fixtures/exam-pdf/two-column.txt", import.meta.url), "utf8"),
      );
      writePdf(prova, [pageText.split("\n")]);
      const gabarito = fileURLToPath(new URL("../fixtures/exam-pdf/gabarito-single.txt", import.meta.url));

      const statementOne = "A difração de raios X permite identificar as fases presentes na amostra.";
      const optionsOne = [
        "A lei de Bragg relaciona o ângulo de difração com o espaçamento entre planos.",
        "O difratograma mostra picos em posições características de cada fase.",
        "A largura do pico depende do tamanho do cristalito.",
        "O fundo da medida vem da fluorescência da amostra.",
        "A intensidade relativa depende dos fatores de estrutura.",
      ];
      const statementTwo = "Qual é a relação entre o ângulo de difração e o espaçamento interplanar?";
      const optionsTwo = ["d = λ / (2 sen θ)", "d = 2 λ sen θ", "d = λ sen θ", "d = 2 λ / sen θ", "d = λ / sen θ"];
      const draft = (number: number, statement: string, options: string[], needsFigure: boolean, guess: string) =>
        JSON.stringify({
          number,
          discursive: false,
          page: 1,
          statement,
          options,
          items: [],
          needsFigure,
          key: guess,
        });
      const stub = scriptedModel([
        draft(1, statementOne, optionsOne, true, SENTINEL_ANSWER),
        draft(2, statementTwo, optionsTwo, false, "E"),
        JSON.stringify({ boxes: [{ x: 100, y: 500, w: 400, h: 300 }] }),
      ]);
      const ui = makeCtx(runtime.notifications, { model: stub.model, registry: stub.registry });

      await command(runtime.commands, "bank").handler(
        `build --prova "${prova}" --gabarito "${gabarito}" --id prova-135 --board INEP --year 2026`,
        ui.ctx,
      );

      const bank = runtime.rt.evidence.getBank("prova-135");
      assert.ok(bank, `the bank was imported\n${runtime.notifications.join("\n")}`);
      assert.equal(bank.origin, "official", "the gabarito made it official");
      assert.equal(bank.questionCount, 2);
      assert.equal(runtime.rt.evidence.verifyAnswer("prova-135-q1", "A").ok, true, "key 1 comes from the gabarito");
      assert.equal(
        runtime.rt.evidence.verifyAnswer("prova-135-q1", SENTINEL_ANSWER).ok,
        false,
        "the model's guess is ignored",
      );
      assert.equal(runtime.rt.evidence.verifyAnswer("prova-135-q2", "B").ok, true, "key 2 comes from the gabarito");
      assert.equal(
        runtime.rt.evidence.verifyAnswer("prova-135-q2", "E").ok,
        false,
        "the model's second guess is ignored",
      );
      assert.equal(
        runtime.rt.evidence.questionFigures("prova-135-q1").length,
        1,
        "the question keeps its linked figure",
      );
      assert.ok(existsSync(join(runtime.dir, "prova-135.json")), "the bank file is written next to the prova");

      await command(runtime.commands, "bank").handler("show prova-135", ui.ctx);
      const shown = runtime.notifications.at(-1) ?? "";
      assert.match(shown, /prova-135 · origem: oficial/);
      assert.match(shown, /Total: 2 · sem gabarito: 0 · com figuras: 1/);
      assert.equal(shown.includes(SENTINEL_ANSWER), false, "the model's guessed key never reaches /bank show");
      assert.doesNotMatch(shown, /chave|resposta correta/i, "the show view has no key field");
    } finally {
      runtime.close();
      rmSync(runtime.dir, { recursive: true, force: true });
    }
  });

  it("21.4 a profile simulation follows the edital sections", async () => {
    const runtime = await openRuntime();
    try {
      const profilePath = fileURLToPath(new URL("../fixtures/profiles/enade-ecomp-2026.json", import.meta.url));
      await command(runtime.commands, "concurso").handler(`add "${profilePath}"`, runtime.ctx);

      runtime.rt.evidence.addBank({
        bankId: "enade-135-fg",
        origin: "official",
        board: "INEP/ENADE",
        year: 2026,
        questions: [
          {
            questionId: "q-135-fg-1",
            statement: "Formação geral 1.",
            kind: "multiple_choice",
            options: ["A", "B", "C", "D", "E"],
            key: "A",
            skills: ["fg_formacao_geral"],
          },
          {
            questionId: "q-135-fg-2",
            statement: "Formação geral 2.",
            kind: "multiple_choice",
            options: ["A", "B", "C", "D", "E"],
            key: "B",
            skills: ["fg_formacao_geral"],
          },
        ],
      });
      runtime.rt.evidence.addBank({
        bankId: "enade-135-ce",
        origin: "official",
        board: "INEP/ENADE",
        year: 2026,
        questions: [
          {
            questionId: "q-135-ce-1",
            statement: "Componente específico objetivo.",
            kind: "multiple_choice",
            options: ["A", "B", "C", "D", "E"],
            key: "A",
            skills: ["ce_redes"],
          },
          {
            questionId: "q-135-ce-disc",
            statement: "Componente específico discursivo.",
            kind: "discursive",
            rubricId: "rub-135-prova",
            skills: ["ce_redes"],
          },
        ],
      });

      await command(runtime.commands, "concurso").handler("link enade-ecomp-2026 enade-135-fg", runtime.ctx);
      await command(runtime.commands, "concurso").handler("link enade-ecomp-2026 enade-135-ce", runtime.ctx);
      await command(runtime.commands, "exam").handler("--profile enade-ecomp-2026", runtime.ctx);

      const session = runtime.rt.session;
      assert.ok(session, "the profile started a simulation");
      const started = session.harness.snapshot();
      assert.equal(started.mode, "exam_simulation");
      const parameters = readExamParameters(session.target.publicParameters);
      assert.ok(parameters);
      assert.equal(parameters.profileId, "enade-ecomp-2026");
      assert.equal(parameters.n, 4, "2 FG + 1 CE objective + 1 discursive");
      assert.deepEqual(
        [...new Set((parameters.questionIds ?? []).map((id) => parameters.sections?.[id]))].sort(),
        ["ce-disc", "ce-obj", "fg"],
        "every drawn question carries its edital section",
      );
      assert.equal(
        Math.round((Date.parse(started.deadlineAt ?? "") - Date.parse(parameters.startedAt)) / 60_000),
        240,
        "the official time is 240 minutes",
      );
      assert.match(session.target.statement, /ENADE 2026 — Engenharia de Computação/);

      const warnings = runtime.notifications.join("\n");
      assert.match(warnings, /seção Formação Geral — objetivas: faltam 13 objetivas/);
      assert.match(warnings, /seção Componente Específico — objetivas: faltam 29 objetivas/);
      assert.match(runtime.notifications.at(-1) ?? "", /enade-ecomp-2026|ENADE 2026/);
    } finally {
      runtime.close();
      rmSync(runtime.dir, { recursive: true, force: true });
    }
  });

  it("21.5 no web route shows another question's figure during a simulation", async () => {
    const fixture = makeWebFixture();
    const running = await startServer(fixture);
    try {
      const current = await jsonRequest(running, "/api/view/exam.current");
      assert.equal(current.status, 200);
      assert.deepEqual(current.body.figureIds, ["fig-135-q1"], "the card names only the current question's figure");

      const own = await rawRequest(running, "/api/figure/fig-135-q1");
      assert.equal(own.status, 200, "the current question's figure is served");
      assert.match(String(own.headers["content-type"]), /image\/png/);

      const other = await rawRequest(running, "/api/figure/fig-135-q2");
      assert.equal(other.status, 403, "the next question's figure is hidden during the simulation");

      const browser = await jsonRequest(running, "/api/view/provas.banco?id=banco-135");
      assert.equal(browser.status, 200);
      assert.equal(browser.body.blocked, true, "the bank browser is refused while the simulation runs");
      assert.deepEqual(browser.body.questions, [], "no statement can be read ahead");
      assert.equal(browser.body.message, "simulado em andamento");
      assert.equal(JSON.stringify(browser.body).includes(SENTINEL_ANSWER), false, "the browser never exposes a key");
    } finally {
      await running.close();
      fixture.cleanup();
    }
  });

  it("21.6 an API key never leaves auth.json", async () => {
    const fixture = makeConfigFixture();
    const running = await startServer(fixture);
    const logged: string[] = [];
    const originalStderr = process.stderr.write;
    const originalStdout = process.stdout.write;
    process.stderr.write = ((chunk: unknown) => {
      logged.push(String(chunk));
      return true;
    }) as typeof process.stderr.write;
    process.stdout.write = ((chunk: unknown) => {
      logged.push(String(chunk));
      return true;
    }) as typeof process.stdout.write;
    try {
      const saved = await jsonRequest(running, "/api/config/key", {
        method: "POST",
        body: { provider: "moonshot", key: SENTINELA_FICTICIA },
      });
      assert.equal(saved.status, 200);
      assert.equal(saved.body.ok, true);
      assert.equal(saved.text.includes(SENTINELA_FICTICIA), false, "the response never echoes the value");

      const auth = JSON.parse(readFileSync(fixture.authPath, "utf8")) as Record<string, unknown>;
      assert.deepEqual(auth, { moonshot: { type: "api_key", key: SENTINELA_FICTICIA } });

      const catalog = await jsonRequest(running, "/api/config/models");
      assert.equal(catalog.status, 200);
      assert.equal(catalog.text.includes(SENTINELA_FICTICIA), false, "the catalog shows a hint, never the value");

      for (const file of filesUnder(fixture.root)) {
        if (file === fixture.authPath) continue;
        assert.equal(
          readFileSync(file, "utf8").includes(SENTINELA_FICTICIA),
          false,
          `the saved value appears only in auth.json, not in ${file}`,
        );
      }
    } finally {
      process.stderr.write = originalStderr;
      process.stdout.write = originalStdout;
      await running.close();
      fixture.cleanup();
    }
    assert.equal(logged.join("").includes(SENTINELA_FICTICIA), false, "no server log carries the value");
  });

  it("21.7 only an approved book figure is visible with the source closed", async () => {
    const runtime = await openRuntime();
    try {
      const sourceId = "manual";
      runtime.rt.evidence.addSource({
        sourceId,
        hash: "sha256:manual",
        role: "primary",
        authority: 1,
        lineage: "independent",
      });
      const figure = addOriginal(runtime.rt.evidence, runtime.paths.figuresDir, "manual-p12-1", sourceId, 1);
      const other = addOriginal(runtime.rt.evidence, runtime.paths.figuresDir, "manual-p12-2", sourceId, 2);

      const target: Target = {
        targetId: "livro-135",
        statement: "Interpretar o difratograma da figura do livro",
        domainId: crystallographyPack.id,
        domainVersion: crystallographyPack.version,
        retention: "consultar",
        requiredSlots: [],
        hiddenCues: [],
        publicParameters: { a_nm: 0.3615, hkl: [1, 1, 1], wavelength_nm: 0.1542, order: 1 },
        sourceIds: [sourceId],
      };
      const harness = Harness.begin(crystallographyPack, runtime.rt.store, "s135-figure", target);
      runtime.rt.session = { harness, target };

      // The source is open: the learner can look at the figure and approve it.
      await command(runtime.commands, "figure").handler(figure.assetId, runtime.ctx);
      assert.match(runtime.notifications.at(-1) ?? "", /figura original da fonte/);
      await command(runtime.commands, "figure").handler(`approve ${figure.assetId}`, runtime.ctx);
      assert.match(runtime.notifications.at(-1) ?? "", /aprovada como estímulo/);

      const turn: TutorTurnWithStimulus = {
        phase: "Target",
        actionKind: "attempt",
        instruction: "Calcule d_hkl e 2θ para o item.",
        sourceVisibility: "visible",
        hintLevel: "none",
        diagnosis: null,
        stimulusFigureId: figure.assetId,
      };
      const accepted = harness.acceptTurn(turn);
      assert.equal(accepted.status, "accepted");
      assert.equal(harness.snapshot().sourceVisibility, "hidden", "posing the item closes the source");
      await runHook(
        runtime.handlers,
        "tool_result",
        { toolName: "tutor_turn", input: turn, content: [{ type: "text", text: "ACCEPTED (accepted)." }] },
        runtime.ctx,
      );

      // Policy: unapproved figures never show in the closed phase; the one the
      // current item names and the learner approved does.
      assert.equal(
        figureVisible({
          phase: "ClosedAttempt",
          mode: "study",
          assetId: figure.assetId,
          currentQuestionId: null,
          questionFigureIds: [],
          approvedStimulus: false,
        }),
        false,
        "without approval the book figure stays hidden",
      );
      assert.equal(
        figureVisible({
          phase: "ClosedAttempt",
          mode: "study",
          assetId: figure.assetId,
          currentQuestionId: null,
          questionFigureIds: [figure.assetId],
          approvedStimulus: true,
        }),
        true,
        "the approved figure named by the item is visible",
      );

      await command(runtime.commands, "figure").handler(figure.assetId, runtime.ctx);
      assert.match(runtime.notifications.at(-1) ?? "", /figura original da fonte/);
      await command(runtime.commands, "figure").handler(other.assetId, runtime.ctx);
      assert.match(runtime.notifications.at(-1) ?? "", /fonte fechada/);
    } finally {
      runtime.close();
      rmSync(runtime.dir, { recursive: true, force: true });
    }
  });
});

// --- helpers for the web scenarios -----------------------------------------

interface WebFixture {
  root: string;
  dataDir: string;
  paths: ProfilePaths;
  workspace: string;
  cleanup(): void;
}

interface ConfigFixture extends WebFixture {
  agentDir: string;
  authPath: string;
  settingsPath: string;
}

function addOriginal(
  evidence: SqliteEvidenceStore,
  figuresDir: string,
  assetId: string,
  sourceId: string,
  page: number,
): FigureAssetInput {
  const file = join(sourceId, `${assetId}.png`);
  const path = join(figuresDir, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, PNG);
  const asset: FigureAssetInput = {
    assetId,
    figureClass: "original_source_figure",
    file,
    sha256: `sha256:${assetId}`,
    sourceId,
    locator: `p. 12, fig. ${page}`,
  };
  evidence.addAsset(asset);
  return asset;
}

function makeWebFixture(): WebFixture {
  const root = mkdtempSync(join(tmpdir(), "learning-os-s135-web-"));
  const dataDir = join(root, "data");
  const workspace = join(root, "workspace");
  const paths = profilePaths(dataDir, "default");
  ensureProfile(paths);
  setActiveProfile(dataDir, "default");
  mkdirSync(workspace, { recursive: true });

  const bankId = "banco-135";
  const evidence = new SqliteEvidenceStore(paths.evidenceDb);
  try {
    evidence.addSource({
      sourceId: `bank:${bankId}`,
      hash: "sha256:banco-135",
      role: "exercise",
      authority: 1,
      lineage: "independent",
      title: "Banco 135",
    });
    evidence.addBank({
      bankId,
      origin: "official",
      board: "INEP",
      year: 2026,
      questions: [
        {
          questionId: "q-135-web-1",
          statement: "No circuito da figura, qual é a corrente no resistor?",
          kind: "multiple_choice",
          options: ["1 A", "2 A", "3 A", "4 A", "5 A"],
          key: SENTINEL_ANSWER,
          skills: ["ce_redes"],
          figures: [{ assetId: "fig-135-q1", caption: "Circuito da questão 1" }],
        },
        {
          questionId: "q-135-web-2",
          statement: "Qual é a unidade de capacitância no SI?",
          kind: "multiple_choice",
          options: ["farad", "henry", "tesla", "weber", "ohm"],
          key: "A",
          skills: ["ce_redes"],
          figures: [{ assetId: "fig-135-q2", caption: "Circuito da questão 2" }],
        },
      ],
    });
    for (const assetId of ["fig-135-q1", "fig-135-q2"]) {
      const file = join("banks", bankId, `${assetId}.png`);
      const absolute = join(paths.figuresDir, file);
      mkdirSync(dirname(absolute), { recursive: true });
      writeFileSync(absolute, PNG);
      evidence.addAsset({
        assetId,
        figureClass: "original_source_figure",
        file,
        sha256: `sha256:${assetId}`,
        sourceId: `bank:${bankId}`,
        locator: `questão ${assetId}`,
      });
    }
  } finally {
    evidence.close();
  }

  const deadlineAt = "2026-11-30T10:30:00.000Z";
  const learner = new SqliteLearnerStore(paths.learnerDb);
  try {
    learner.save({
      sessionId: "exam-web-135",
      target: {
        targetId: "exam:banco-135",
        statement: "ENADE — 2 questões · 30 min",
        domainId: "exam",
        domainVersion: "1",
        retention: "descartar",
        requiredSlots: [],
        hiddenCues: [],
        publicParameters: {
          bankId,
          seed: 135,
          n: 2,
          allowGenerated: true,
          startedAt: "2026-11-30T10:00:00.000Z",
          questionIds: ["q-135-web-1", "q-135-web-2"],
        },
      },
      phase: "ClosedAttempt",
      sourceVisibility: "hidden",
      hintLevel: "none",
      currentItem: { itemId: "q-135-web-1", publicParameters: {}, kind: "original" },
      attempts: [],
      slots: [],
      violations: [],
      lastDiagnosis: null,
      schedule: null,
      itemTainted: false,
      retrievalSessionId: null,
      rejectionStreak: 0,
      mode: "exam_simulation",
      deadlineAt,
      submittedAt: null,
    });
  } finally {
    learner.close();
  }

  writeFileSync(
    join(paths.dir, ".web-state.json"),
    JSON.stringify({
      phase: "ClosedAttempt",
      sourceVisibility: "hidden",
      sessionId: "exam-web-135",
      targetId: "exam:banco-135",
      updatedAt: "2026-11-30T10:05:00.000Z",
    }),
    "utf8",
  );

  return {
    root,
    dataDir,
    paths,
    workspace,
    cleanup(): void {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function makeConfigFixture(): ConfigFixture {
  const root = mkdtempSync(join(tmpdir(), "learning-os-s135-config-"));
  const agentDir = join(root, "agent");
  const dataDir = join(root, "data");
  const workspace = join(root, "workspace");
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(workspace, { recursive: true });
  const paths = profilePaths(dataDir, "default");
  ensureProfile(paths);
  setActiveProfile(dataDir, "default");
  const authPath = join(agentDir, "auth.json");
  const settingsPath = join(agentDir, "settings.json");
  writeFileSync(authPath, "{}\n", "utf8");
  writeFileSync(settingsPath, `${JSON.stringify({ theme: "dark" })}\n`, "utf8");
  writeFileSync(
    join(agentDir, "models.json"),
    `${JSON.stringify({
      providers: {
        moonshot: { name: "Moonshot AI", models: [{ id: "kimi-k3", name: "Kimi K3" }] },
      },
    })}\n`,
    "utf8",
  );
  return {
    root,
    dataDir,
    paths,
    workspace,
    agentDir,
    authPath,
    settingsPath,
    cleanup(): void {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

const FAKE_PI = `#!/usr/bin/env node
// Fake Pi RPC endpoint for tests/uat/v3-1.test.ts: no model, no network.
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline = buffer.indexOf("\\n");
  while (newline !== -1) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    if (line.trim().length > 0) handle(line);
    newline = buffer.indexOf("\\n");
  }
});
process.stdin.on("end", () => process.exit(0));

function write(record) {
  process.stdout.write(JSON.stringify(record) + "\\n");
}

function model(provider, id, name) {
  return { provider, id, name, reasoning: true, input: ["text", "image"] };
}

function respond(command, data) {
  write({ id: command.id, type: "response", command: command.type, success: true, data });
}

function handle(line) {
  const command = JSON.parse(line);
  if (command.type === "get_available_models") {
    respond(command, { models: [model("moonshot", "kimi-k3", "Kimi K3")] });
    return;
  }
  if (command.type === "get_state") {
    respond(command, { model: model("moonshot", "kimi-k3", "Kimi K3") });
    return;
  }
  if (command.type === "set_model") {
    respond(command, model(command.provider, command.modelId, command.modelId));
    return;
  }
  if (command.type === "prompt") {
    respond(command, { disposition: "started" });
    return;
  }
  respond(command, {});
}
`;

function writeFakePi(root: string): string {
  const path = join(root, "fake-pi.mjs");
  writeFileSync(path, FAKE_PI, "utf8");
  chmodSync(path, 0o755);
  return path;
}

async function startServer(fixture: WebFixture): Promise<RunningWebServer> {
  const agentDir = "agentDir" in fixture ? (fixture as ConfigFixture).agentDir : join(fixture.root, "agent");
  mkdirSync(agentDir, { recursive: true });
  return startWebServer({
    port: 0,
    workspace: fixture.workspace,
    dataDir: fixture.dataDir,
    profileDir: fixture.paths.dir,
    piBin: writeFakePi(fixture.root),
    env: { ...process.env, PI_CODING_AGENT_DIR: agentDir },
  });
}

interface RawResponse {
  status: number;
  headers: IncomingHttpHeaders;
  text: string;
}

/** A request with the token, for the figure route and the JSON views. */
function rawRequest(
  running: RunningWebServer,
  path: string,
  options: { method?: string; body?: unknown } = {},
): Promise<RawResponse> {
  const payload = options.body === undefined ? undefined : JSON.stringify(options.body);
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { "X-Learning-OS-Token": running.token };
    if (payload !== undefined) {
      headers["Content-Type"] = "application/json";
      headers["Content-Length"] = String(Buffer.byteLength(payload));
    }
    const request = httpRequest(
      new URL(path, `http://127.0.0.1:${running.port}`),
      { method: options.method ?? "GET", headers },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            text: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    request.setTimeout(10_000, () => request.destroy(new Error("request timed out")));
    request.on("error", reject);
    request.end(payload);
  });
}

async function jsonRequest(
  running: RunningWebServer,
  path: string,
  options: { method?: string; body?: unknown } = {},
): Promise<RawResponse & { body: Record<string, unknown> }> {
  const response = await rawRequest(running, path, options);
  const body =
    response.text.length > 0 && String(response.headers["content-type"]).includes("application/json")
      ? (JSON.parse(response.text) as Record<string, unknown>)
      : {};
  return { ...response, body };
}

/** Latin-1-safe text for the minimal PDF fixture, with the same words. */
function asciiFixture(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "");
}

function filesUnder(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...filesUnder(path));
    else if (entry.isFile()) files.push(path);
  }
  return files;
}
