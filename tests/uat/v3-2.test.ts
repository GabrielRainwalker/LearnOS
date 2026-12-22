/**
 * S-161 — V3.2 in `uat:auto`: chapter study in the web, the notebook closing
 * with the source, confirmed exam rules, diagnostic training, supervised source
 * candidates, hidden listening transcripts and the Aprofundar gate, plus the
 * web route classification.
 *
 * The extension commands, the harness, the SQLite stores and the web views are
 * real; Pi and the models are scripted and the fixtures are the S-137…S-160
 * ones. Every scenario runs without a live model, a real PDF or the network.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { Harness } from "../../src/core/controller.ts";
import { deepenUnlocked } from "../../src/core/deepen.ts";
import { buildExamResult, type ExamProfile } from "../../src/core/exam.ts";
import type { Attempt, ExerciseState, Phase, SlotKind, Target } from "../../src/core/types.ts";
import { LANGUAGE_EN_ID, languageEnPack, setListeningKeyResolver } from "../../src/packs/language-en/index.ts";
import { listeningKeyResolver, type QuestionBankInput, SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { appendNote } from "../../src/state/notebook.ts";
import { ensureProfile, type ProfilePaths, profilePaths } from "../../src/state/profiles.ts";
import { WEB_ROUTES } from "../../web/server.ts";
import type { AprofundarView } from "../../web/views/aprofundar.ts";
import { CadernoClosedError } from "../../web/views/caderno.ts";
import { type EstudarFimView, estudarFim } from "../../web/views/estudar.ts";
import type { IdiomasEscutaView } from "../../web/views/idiomas.ts";
import { openReadOnlyDatabases } from "../../web/views/index.ts";
import { type EstudarCapitulosView, isViewArea, loadView, type StudyCurrentView } from "../../web/views.ts";
import { pdfBuffer } from "../fixtures/pdf/make-pdf.ts";

/** Readable fakes; never random-looking (S-103/S-131 notes). */
const SENTINEL_ANSWER = "GABARITO-SENTINELA-1610";
const SOURCE_ID = "livro";
const SOURCE_TITLE = "Biologia Geral";
const CHAPTER_TITLE = "Cloroplastos";
const ITEM_ID = "livro-cap2-aplicar-1";
const ITEM_PROMPT = "Qual pigmento capta a luz usada na fotossíntese?";
const ITEM_OPTIONS = ["clorofila", "glicose", "amido", "celulose", "lipídio"];
const NOW = new Date("2026-12-02T12:00:00.000Z");

const PROFILE: ExamProfile = {
  profileId: "concurso-161",
  title: "Concurso — regras 2026",
  board: "CEBRASPE",
  year: 2026,
  durationMinutes: 60,
  optionsPerQuestion: 5,
  sections: [{ id: "objetivas", label: "Objetivas", kind: "multiple_choice", count: 2, skills: ["redes"] }],
  knowledge: [{ skill: "redes", label: "Redes" }],
};

const RULES_BANK: QuestionBankInput = {
  bankId: "concurso-161-regras",
  origin: "official",
  board: "CEBRASPE",
  year: 2026,
  profileId: PROFILE.profileId,
  questions: [
    {
      questionId: "q-161-regras-1",
      statement: "Questão 1.",
      kind: "multiple_choice",
      options: ["A", "B", "C", "D", "E"],
      key: "A",
      skills: ["redes"],
    },
    {
      questionId: "q-161-regras-2",
      statement: "Questão 2.",
      kind: "multiple_choice",
      options: ["A", "B", "C", "D", "E"],
      key: "B",
      skills: ["redes"],
    },
  ],
};

/** Every question shares one skill, so any drawn question has a retest partner. */
const DIAGNOSTIC_BANK: QuestionBankInput = {
  bankId: "concurso-161-diagnostico",
  origin: "official",
  board: "CEBRASPE",
  year: 2024,
  questions: [
    {
      questionId: "q-161-d-a",
      statement: "Qual é o ângulo de Bragg para a reflexão (111)?",
      kind: "multiple_choice",
      options: ["21,68°", "31,00°"],
      key: "A",
      skills: ["bragg-law"],
    },
    {
      questionId: "q-161-d-b",
      statement: "Calcule 2θ para a reflexão (200).",
      kind: "multiple_choice",
      options: ["25,30°", "50,60°"],
      key: "A",
      skills: ["bragg-law"],
    },
    {
      questionId: "q-161-d-c",
      statement: "Calcule 2θ para a reflexão (220).",
      kind: "multiple_choice",
      options: ["36,20°", "72,40°"],
      key: "A",
      skills: ["bragg-law"],
    },
    {
      questionId: "q-161-d-d",
      statement: "Calcule 2θ para a reflexão (311).",
      kind: "multiple_choice",
      options: ["44,00°", "88,00°"],
      key: "A",
      skills: ["bragg-law"],
    },
  ],
};

// --- shared fixtures -------------------------------------------------------

interface ExtensionPaths extends ProfilePaths {
  dataDir: string;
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
    sendMessage?(message: unknown, options?: unknown): void;
  };
  paths: ExtensionPaths;
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: { harness: Harness; target: Target } | null;
  exploring?: { since: string; topic?: string } | null;
  refreshUi(ctx: unknown): void;
}

interface LaneModule {
  registerSourcesCommands?(rt: FakeRuntime): void;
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
  paths: ExtensionPaths;
  commands: Map<string, CommandDefinition>;
  handlers: Map<string, HookHandler[]>;
  notifications: string[];
  ctx: unknown;
  close(): void;
}

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  src: string;
  alt: string;
  hidden: boolean;
  type: string;
  value: string;
  href: string;
  attrs: Record<string, string>;
  children: FakeNode[];
  listeners: Record<string, (() => void)[]>;
  append(...nodes: FakeNode[]): void;
  appendChild(node: FakeNode): void;
  replaceChildren(...nodes: FakeNode[]): void;
  setAttribute(name: string, value: string): void;
  addEventListener(type: string, listener: () => void): void;
  remove(): void;
  dispatch(type: string): void;
}

interface FakeDocument {
  createElement(tag: string): FakeNode;
}

interface EstudarModule {
  renderCapitulos(
    view: EstudarCapitulosView,
    container: FakeNode,
    document: FakeDocument,
    onCommand: (command: string) => void,
  ): void;
  renderSourceColumn(
    view: StudyCurrentView,
    container: FakeNode,
    document: FakeDocument,
    options?: { pageUrl?: (sourceId: string, page: number) => string },
  ): void;
  renderFim(
    view: EstudarFimView,
    container: FakeNode,
    document: FakeDocument,
    onCommand: (command: string) => void,
  ): void;
}

interface AprofundarModule {
  renderAprofundar(view: AprofundarView, body: FakeNode, onCommand: (command: string) => void, doc: FakeDocument): void;
}

function tempDataDir(prefix: string): { dir: string; paths: ProfilePaths } {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const paths = profilePaths(dir, "default");
  ensureProfile(paths);
  return { dir, paths };
}

function extensionPaths(dataDir: string): ExtensionPaths {
  const paths = profilePaths(dataDir, "default");
  ensureProfile(paths);
  return { ...paths, dataDir, profileLocked: true };
}

function fakeNode(tag: string): FakeNode {
  return {
    tag,
    className: "",
    textContent: "",
    src: "",
    alt: "",
    hidden: false,
    type: "",
    value: "",
    href: "",
    attrs: {},
    children: [],
    listeners: {},
    append(...nodes: FakeNode[]): void {
      this.children.push(...nodes);
    },
    appendChild(node: FakeNode): void {
      this.children.push(node);
    },
    replaceChildren(...nodes: FakeNode[]): void {
      this.children = nodes;
    },
    setAttribute(name: string, value: string): void {
      this.attrs[name] = value;
    },
    addEventListener(type: string, listener: () => void): void {
      const list = this.listeners[type] ?? [];
      list.push(listener);
      this.listeners[type] = list;
    },
    remove(): void {
      // The renderers rebuild containers instead of removing single nodes.
    },
    dispatch(type: string): void {
      for (const listener of this.listeners[type] ?? []) listener();
    },
  };
}

function fakeDocument(): FakeDocument {
  return {
    createElement(tag: string): FakeNode {
      return fakeNode(tag);
    },
  };
}

function allNodes(node: FakeNode): FakeNode[] {
  return [node, ...node.children.flatMap(allNodes)];
}

function textOf(node: FakeNode): string {
  if (node.hidden) return "";
  return [node.textContent, ...node.children.map(textOf)].join(" ");
}

function buttonsByText(root: FakeNode, label: string | RegExp): FakeNode[] {
  return allNodes(root).filter(
    (node) =>
      node.tag === "button" && (typeof label === "string" ? node.textContent === label : label.test(node.textContent)),
  );
}

function writeHarnessState(
  paths: ProfilePaths,
  phase: string | null,
  sourceVisibility: "visible" | "hidden",
  sessionId: string | null,
  targetId: string | null,
): void {
  writeFileSync(
    join(paths.dir, ".web-state.json"),
    JSON.stringify({ phase, sourceVisibility, sessionId, targetId, updatedAt: NOW.toISOString() }),
    "utf8",
  );
}

function chapterTarget(ord: number, category: string): Target {
  return {
    targetId: `${SOURCE_ID}-cap${ord}-${category}`,
    statement: `Aplicar os conceitos do capítulo ${ord}: ${CHAPTER_TITLE}`,
    domainId: "reading.generic",
    domainVersion: "1.0.0",
    retention: "fluente",
    requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
    hiddenCues: [],
    publicParameters: {
      sourceId: SOURCE_ID,
      chapterOrd: ord,
      category,
      itemId: `${SOURCE_ID}-cap${ord}-${category}-1`,
    },
    discipline: SOURCE_TITLE,
    sourceIds: [SOURCE_ID],
  };
}

function exercise(
  sessionId: string,
  target: Target,
  options: {
    phase?: Phase;
    slots?: SlotKind[];
    attempts?: Attempt[];
    schedule?: ExerciseState["schedule"];
    mode?: ExerciseState["mode"];
  } = {},
): ExerciseState {
  return {
    sessionId,
    target,
    phase: options.phase ?? "ClosedAttempt",
    sourceVisibility: "hidden",
    hintLevel: "none",
    currentItem: { itemId: target.targetId, publicParameters: target.publicParameters, kind: "original" },
    attempts: options.attempts ?? [],
    slots: (options.slots ?? []).map((slot) => ({
      targetId: target.targetId,
      slot,
      attemptId: `${sessionId}-${slot}`,
      filledAt: "2026-12-02T11:00:00.000Z",
    })),
    violations: [],
    lastDiagnosis: null,
    schedule: options.schedule ?? null,
    itemTainted: false,
    retrievalSessionId: null,
    rejectionStreak: 0,
    mode: options.mode ?? "study",
    deadlineAt: null,
    submittedAt: null,
  };
}

function attempt(target: Target, itemId: string, ok: boolean, at: string, sessionId: string): Attempt {
  return {
    attemptId: `${sessionId}-${itemId}`,
    targetId: target.targetId,
    sessionId,
    phase: "ClosedAttempt",
    itemId,
    production: ok ? "clorofila" : "glicose",
    values: { answer: ok ? "clorofila" : "glicose" },
    sourceVisibility: "hidden",
    hintLevel: "none",
    verification: { ok, fields: [], failedFields: ok ? [] : ["answer"] },
    createdAt: at,
  };
}

async function loadModule<T>(path: string): Promise<T> {
  const url = new URL(`../../extensions/learning-os/${path}`, import.meta.url).href;
  return (await import(url)) as T;
}

function makeContext(
  options: { hasUI?: boolean; model?: Record<string, unknown>; registry?: unknown } = {},
): CapturedUi {
  const notifications: string[] = [];
  const ctx = {
    hasUI: options.hasUI ?? false,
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

async function openRuntime(dataDir: string): Promise<RuntimeHandles> {
  const paths = extensionPaths(dataDir);
  const store = new SqliteLearnerStore(paths.learnerDb);
  const evidence = new SqliteEvidenceStore(paths.evidenceDb);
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
      sendMessage: () => {},
    },
    paths,
    store,
    evidence,
    session: null,
    exploring: null,
    refreshUi: () => {},
  };

  (await loadModule<RegisterModule>("hooks.ts")).register(rt);
  (await loadModule<RegisterModule>("commands/study-resume.ts")).register(rt);
  (await loadModule<LaneModule>("commands/sources/index.ts")).registerSourcesCommands?.(rt);
  (await loadModule<LaneModule>("commands/adaptive/index.ts")).registerAdaptiveCommands?.(rt);
  const captured = makeContext();

  return {
    dir: dataDir,
    rt,
    paths,
    commands,
    handlers,
    notifications: captured.notifications,
    ctx: captured.ctx,
    close() {
      (rt.session?.harness as unknown as { close?: () => void } | undefined)?.close?.();
      store.close();
      evidence.close();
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

/** A model that returns one scripted JSON reply; every call is counted. */
function scriptedHelper(text: string): {
  readonly ctx: unknown;
  readonly calls: number;
  readonly notifications: string[];
} {
  const notifications: string[] = [];
  let calls = 0;
  const model = {
    provider: "stub",
    id: "helper-161",
    api: "stub-helper",
    name: "Stub helper",
    cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
  };
  const ctx = {
    hasUI: false,
    cwd: process.cwd(),
    model,
    ui: {
      setStatus: () => {},
      setWidget: () => {},
      notify: (message: string) => {
        notifications.push(message);
      },
      confirm: async () => true,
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
    ctx,
    notifications,
    get calls() {
      return calls;
    },
  };
}

async function withRuntime(run: (handle: RuntimeHandles) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learning-os-s161-"));
  const handle = await openRuntime(dir);
  try {
    await run(handle);
  } finally {
    handle.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Starts the profile exam, answers every question with A and submits it. */
async function runProfileExam(handle: RuntimeHandles): Promise<string> {
  const { commands, handlers, ctx, rt } = handle;
  await command(commands, "exam").handler(`--profile ${PROFILE.profileId}`, ctx);
  const session = rt.session;
  assert.ok(session, "the profile started a simulation");
  const parameters = session.target.publicParameters;
  const questionIds = Array.isArray(parameters["questionIds"]) ? (parameters["questionIds"] as string[]) : [];
  assert.equal(questionIds.length, 2);

  for (let index = 0; index < questionIds.length; index++) {
    // q-161-regras-1 has key A (correct) and q-161-regras-2 has key B (wrong).
    assert.equal(await submitText(handlers, "A", ctx), "[resposta registrada]");
  }
  await command(commands, "exam").handler("submit", ctx);
  return handle.notifications.at(-1) ?? "";
}

// --- 22.1 ------------------------------------------------------------------

describe("S-161 — V3.2 in uat:auto", () => {
  it("22.1 chapter study reaches the first question and the end screen", async () => {
    const { dir, paths } = tempDataDir("learning-os-s161-chapter-");
    try {
      const targets = [chapterTarget(1, "reconhecer"), chapterTarget(2, "aplicar"), chapterTarget(2, "relacionar")];
      const [met, reading, next] = targets;
      assert.ok(met && reading && next);
      const catalog = { targets, courses: [] };

      const evidence = new SqliteEvidenceStore(paths.evidenceDb);
      try {
        evidence.addSource({
          sourceId: SOURCE_ID,
          hash: "sha256:livro",
          role: "primary",
          authority: 1,
          lineage: "independent",
          title: SOURCE_TITLE,
          pages: 30,
        });
        evidence.addBlocks(SOURCE_ID, [
          {
            blockId: "p11-1",
            locator: "p. 11, §1",
            verbatim: "A clorofila capta a luz.",
            extractionConfidence: "high",
          },
        ]);
        evidence.setChapters(SOURCE_ID, [
          { ord: 1, title: "A fotossíntese", startPage: 1, endPage: 10, origin: "manual" },
          { ord: 2, title: CHAPTER_TITLE, startPage: 11, endPage: 20, origin: "manual" },
        ]);
        evidence.addReadingItems([
          {
            itemId: ITEM_ID,
            sourceId: SOURCE_ID,
            chapterOrd: 2,
            kind: "multiple_choice",
            category: "aplicar",
            prompt: ITEM_PROMPT,
            options: ITEM_OPTIONS,
            // The accepted form lives only in the key; it must never reach the web.
            key: { kind: "multiple_choice", answer: "clorofila", accepted: [SENTINEL_ANSWER] },
            citations: [{ blockId: "p11-1", quote: "A clorofila capta a luz" }],
            origin: "ai",
          },
        ]);
      } finally {
        evidence.close();
      }

      const learner = new SqliteLearnerStore(paths.learnerDb);
      try {
        learner.save(exercise("s-met", met, { phase: "Gate", slots: [...met.requiredSlots] }));
        learner.save(exercise("s-read", reading, { phase: "Input", slots: ["closed_production"] }));
      } finally {
        learner.close();
      }

      const estudar = (await import(
        new URL("../../web/public/areas/estudar.js", import.meta.url).href
      )) as EstudarModule;

      // Open the chapter from the Biblioteca/Estudar list.
      const chapters = loadView(paths, "estudar.capitulos", { now: NOW, catalog }) as EstudarCapitulosView;
      assert.equal(chapters.sources.length, 1);
      assert.equal(chapters.sources[0]?.chapters[1]?.title, CHAPTER_TITLE);
      const chapterBody = fakeNode("div");
      const commands: string[] = [];
      estudar.renderCapitulos(chapters, chapterBody, fakeDocument(), (value) => commands.push(value));
      const studyButtons = buttonsByText(chapterBody, "Estudar");
      assert.equal(studyButtons.length, 2, "each chapter with targets offers Estudar");
      studyButtons[1]?.dispatch("click");
      assert.deepEqual(commands, [`/study ${SOURCE_ID} --chapter 2`]);

      // Read the chapter with the source open: the range is visible, no item yet.
      writeHarnessState(paths, "Input", "visible", "s-read", reading.targetId);
      const open = loadView(paths, "study.current", { now: NOW, catalog }) as StudyCurrentView;
      assert.equal(open.sourceVisible, true);
      assert.deepEqual(open.chapter, { ord: 2, title: CHAPTER_TITLE, startPage: 11, endPage: 20 });
      assert.equal(open.item, null, "the question waits for the source to close");

      // Close the source: the first question is pinned and no source text survives.
      writeHarnessState(paths, "ClosedAttempt", "hidden", "s-read", reading.targetId);
      const closed = loadView(paths, "study.current", { now: NOW, catalog }) as StudyCurrentView;
      assert.equal(closed.sourceVisible, false);
      assert.equal(closed.item?.prompt, ITEM_PROMPT);
      assert.deepEqual(closed.item.options, ITEM_OPTIONS);
      assert.equal(JSON.stringify(closed).includes(SENTINEL_ANSWER), false, "the key never reaches the browser");

      const sourceBody = fakeNode("div");
      estudar.renderSourceColumn(closed, sourceBody, fakeDocument());
      assert.equal(allNodes(sourceBody).filter((node) => node.tag === "img").length, 0);
      assert.match(textOf(sourceBody), /fonte fechada/i);

      // The objective is met: the end screen appears with its four actions.
      const attempts = [
        attempt(reading, ITEM_ID, true, "2026-12-02T10:01:00.000Z", "s-read"),
        attempt(reading, "item-2", true, "2026-12-02T10:02:00.000Z", "s-read"),
        attempt(reading, "item-3", false, "2026-12-02T10:03:00.000Z", "s-read"),
      ];
      const reopened = new SqliteLearnerStore(paths.learnerDb);
      try {
        reopened.save(
          exercise("s-read", reading, {
            attempts,
            slots: ["closed_production", "new_item_execution", "later_retrieval"],
            schedule: {
              targetId: reading.targetId,
              question: ITEM_PROMPT,
              dueAt: "2026-12-09T19:00:00.000Z",
              retrievals: 0,
              archived: false,
            },
          }),
        );
      } finally {
        reopened.close();
      }

      const databases = openReadOnlyDatabases(paths);
      let view: EstudarFimView;
      try {
        view = estudarFim(databases.evidence, databases.learner, targets, {
          phase: "Gate",
          sourceVisibility: "hidden",
          sessionId: "s-read",
          targetId: reading.targetId,
          updatedAt: NOW.toISOString(),
        });
      } finally {
        databases.close();
      }
      assert.equal(view.visible, true, "the objective was reached");
      assert.equal(view.targetId, reading.targetId);
      assert.deepEqual(view.chapter, { ord: 2, title: CHAPTER_TITLE });
      assert.equal(view.category, "aplicar");

      const endBody = fakeNode("div");
      const endCommands: string[] = [];
      estudar.renderFim(view, endBody, fakeDocument(), (value) => endCommands.push(value));
      assert.equal(buttonsByText(endBody, /^Rever a pergunta 3$/).length, 1);
      assert.equal(buttonsByText(endBody, /^Próxima/).length, 1);
      assert.equal(buttonsByText(endBody, /^Anotar no caderno$/).length, 1);
      assert.equal(buttonsByText(endBody, /^Voltar ao início$/).length, 1);
      assert.equal(endCommands.length, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // --- 22.2 ----------------------------------------------------------------

  it("22.2 the notebook closes with the source and during a simulation", () => {
    const { dir, paths } = tempDataDir("learning-os-s161-caderno-");
    try {
      appendNote(paths.notesDir, {
        at: new Date(2026, 11, 2, 9, 5),
        text: "Anotei a diferença entre clorofila e cloroplasto.",
        targetId: "livro-cap2-aplicar",
        phase: "ClosedAttempt",
      });

      writeHarnessState(paths, "ClosedAttempt", "visible", "s-open-161", "estudo-161");
      const open = loadView(paths, "caderno", { now: NOW }) as { area: string; notes: { text: string }[] };
      assert.equal(open.area, "caderno");
      assert.equal(open.notes.length, 1);

      writeHarnessState(paths, "ClosedAttempt", "hidden", null, null);
      assert.throws(
        () => loadView(paths, "caderno", { now: NOW }),
        (error: unknown) =>
          error instanceof CadernoClosedError &&
          error.status === 423 &&
          /o caderno fecha junto com a fonte/.test(error.message),
        "the notebook closes with the source",
      );

      const target: Target = {
        targetId: "simulado-161",
        statement: "Simulado de prova.",
        domainId: "exam",
        domainVersion: "1",
        retention: "descartar",
        requiredSlots: [],
        hiddenCues: [],
        publicParameters: { bankId: "banco-161" },
      };
      const learner = new SqliteLearnerStore(paths.learnerDb);
      try {
        learner.save(exercise("s-exam-161", target, { phase: "ClosedAttempt", mode: "exam_simulation" }));
      } finally {
        learner.close();
      }

      writeHarnessState(paths, "ClosedAttempt", "visible", "s-exam-161", target.targetId);
      assert.throws(
        () => loadView(paths, "caderno", { now: NOW }),
        (error: unknown) => error instanceof CadernoClosedError && error.status === 423,
        "the notebook closes during a simulation even with the source visible",
      );

      const exportRoute = WEB_ROUTES.find((route) => route.pattern === "/api/notebook/export");
      assert.deepEqual(exportRoute, {
        method: "GET",
        pattern: "/api/notebook/export",
        access: "read",
        closure: "view",
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // --- 22.3 ----------------------------------------------------------------

  it("22.3 confirmed rules apply the penalty and drafts change nothing", async () => {
    await withRuntime(async (handle) => {
      const { rt, commands } = handle;
      rt.evidence.addProfile(PROFILE);
      rt.evidence.addBank(RULES_BANK);
      const helper = scriptedHelper(
        JSON.stringify([{ key: "wrongPenalty", value: 1, origin: { kind: "learner", ref: "você disse" } }]),
      );

      await command(commands, "concurso").handler("rules propose concurso-161 uma errada anula uma certa", helper.ctx);
      assert.equal(helper.calls, 1, "one helper completion");
      assert.deepEqual(
        rt.evidence.listExamRules(PROFILE.profileId).map((rule) => rule.status),
        ["draft"],
      );

      const draftReport = await runProfileExam(handle);
      assert.match(draftReport, /Acertos: 1\/2/);
      assert.equal(draftReport.includes("ponderada"), false, "a draft rule never reaches the report");
      assert.equal(draftReport.includes("Nota formativa, não oficial"), false);

      await command(commands, "concurso").handler("rules confirm concurso-161", helper.ctx);
      assert.deepEqual(
        rt.evidence.listExamRules(PROFILE.profileId).map((rule) => rule.status),
        ["confirmed"],
      );

      const confirmedReport = await runProfileExam(handle);
      assert.match(confirmedReport, /Acertos: 1\/2/, "the raw count is unchanged");
      assert.match(confirmedReport, /ponderada: 0\/2/, "one wrong cancels the one right answer");
      assert.match(confirmedReport, /Nota formativa, não oficial/, "the score is formative");
    });
  });

  // --- 22.4 ----------------------------------------------------------------

  it("22.4 diagnostic training retests another question and stays out of averages", async () => {
    await withRuntime(async (handle) => {
      const { rt, commands, handlers, ctx, notifications } = handle;
      rt.evidence.addBank(DIAGNOSTIC_BANK);

      await command(commands, "exam").handler("concurso-161-diagnostico --n 2 --diagnostic", ctx);
      const session = rt.session;
      assert.ok(session, "the diagnostic training started");
      const started = session.harness.snapshot();
      assert.equal(started.mode, "diagnostic_training");
      assert.equal(started.deadlineAt, null, "the diagnostic training has no clock");

      const parameters = session.target.publicParameters;
      const diagnostic = parameters["diagnostic"] as {
        drawn: string[];
        gaps: { questionId: string; retestQuestionId: string | null; retestOk: boolean | null }[];
        phase: string;
        current: string | null;
      };
      assert.ok(diagnostic);
      const missed = diagnostic.drawn[0];
      assert.ok(missed);

      // A wrong answer stops at the gap.
      assert.equal(await submitText(handlers, "B", ctx), null);
      assert.equal(
        (session.target.publicParameters["diagnostic"] as { phase: string }).phase,
        "diagnose",
        "the training stops on the missed question",
      );
      assert.match(notifications.at(-1) ?? "", /pausa diagnóstica/);

      await command(commands, "exam").handler("confirm", ctx);
      await command(commands, "exam").handler("next", ctx);
      const retest = (session.target.publicParameters["diagnostic"] as typeof diagnostic).current;
      assert.ok(retest);
      assert.notEqual(retest, missed, "the retest is never the missed question");

      // The retest is unaided, with the source closed, and correct.
      assert.equal(await submitText(handlers, "A", ctx), null);
      const recorded = session.target.publicParameters["diagnostic"] as typeof diagnostic;
      assert.equal(recorded.gaps[0]?.questionId, missed);
      assert.equal(recorded.gaps[0]?.retestQuestionId, retest);
      assert.equal(recorded.gaps[0]?.retestOk, true);

      // Finish the remaining drawn question.
      assert.equal(await submitText(handlers, "A", ctx), null);
      const result = rt.store.getExamResult(started.sessionId);
      assert.ok(result, "the diagnostic training left its durable row");
      assert.equal(result.mode, "diagnostic");
      assert.equal(result.gaps?.length, 1);
      assert.equal(result.gaps?.[0]?.questionId, missed);

      // A simulation result exists too; the diagnostic never enters its averages.
      rt.store.recordExamResult(
        buildExamResult({
          examId: "exam-161-simulation",
          bankId: "simulado-161",
          startedAt: "2026-12-01T10:00:00.000Z",
          submittedAt: "2026-12-01T10:30:00.000Z",
          minutes: 30,
          questions: [
            {
              questionId: "q-161-sim",
              kind: "multiple_choice",
              skills: ["ce-redes"],
              answer: "A",
              ok: true,
              answeredAt: "2026-12-01T10:01:00.000Z",
            },
          ],
        }),
      );

      await command(commands, "progress").handler("", ctx);
      const message = notifications.at(-1) ?? "";
      const apart = message.indexOf("Treino diagnóstico");
      assert.ok(apart >= 0, "diagnostic results have their own section");
      const averages = message.slice(0, apart);
      assert.match(averages, /ce-redes/, "the simulation still contributes to the averages");
      assert.doesNotMatch(averages, /bragg-law/, "the diagnostic skill never enters the averages");
      assert.doesNotMatch(averages, /concurso-161-diagnostico/);
      assert.match(message.slice(apart), /bragg-law · /);
    });
  });

  // --- 22.5 ----------------------------------------------------------------

  it("22.5 no candidate source enters the library without approval", async () => {
    const { dir, paths } = tempDataDir("learning-os-s161-candidates-");
    const store = new SqliteLearnerStore(paths.learnerDb);
    const evidence = new SqliteEvidenceStore(paths.evidenceDb);
    const networkCalls: string[] = [];
    let fetched = 0;
    const finder = {
      mode: "suggest" as const,
      async find() {
        return [
          {
            title: "Cristalografia",
            author: "Cullity",
            locator: "cap. 2",
            url: "https://example.org/cristalografia.pdf",
            why: "base do assunto",
          },
        ];
      },
    };
    const fakeFetch = (async (input: string | URL | Request) => {
      fetched += 1;
      networkCalls.push(String(input));
      const bytes = pdfBuffer([["Rede cubica."], ["Lei de Bragg."]]);
      return new Response(bytes, {
        status: 200,
        headers: {
          "content-type": "application/pdf",
          "content-length": String(bytes.byteLength),
        },
      });
    }) as typeof fetch;
    const stub = makeContext({ hasUI: true });

    try {
      const rt: FakeRuntime = {
        pi: {
          registerCommand: () => {},
          on: () => {},
          sendUserMessage: () => {},
        },
        paths: extensionPaths(dir),
        store,
        evidence,
        session: null,
        refreshUi: () => {},
      };
      const runSources = async (args: string): Promise<void> => {
        let registered: CommandDefinition | undefined;
        rt.pi.registerCommand = (_name, definition) => {
          registered = definition;
        };
        const module = (await import(
          new URL("../../extensions/learning-os/commands/sources/sources.ts", import.meta.url).href
        )) as {
          register(
            runtime: FakeRuntime,
            deps?: { finders?: Record<string, typeof finder>; fetch?: typeof fetch },
          ): void;
        };
        module.register(rt, { finders: { suggest: finder }, fetch: fakeFetch });
        assert.ok(registered, "the sources command was registered");
        await registered.handler(args, stub.ctx);
      };

      await runSources("find estruturas cristalinas");
      const candidates = evidence.listSourceCandidates();
      assert.equal(candidates.length, 1);
      assert.deepEqual(
        candidates.map((candidate) => candidate.status),
        ["proposed"],
      );
      assert.deepEqual(evidence.listSources(), [], "no candidate enters the library before approval");
      assert.equal(fetched, 0, "nothing is downloaded before approval");
      assert.deepEqual(networkCalls, []);

      const candidate = candidates[0];
      assert.ok(candidate);
      await runSources(`approve ${candidate.candidateId}`);
      assert.equal(fetched, 1, "approving a direct PDF downloads exactly that URL");
      assert.equal(networkCalls[0], "https://example.org/cristalografia.pdf");
      assert.equal(evidence.getSourceCandidate(candidate.candidateId)?.status, "approved");
      const sources = evidence.listSources();
      assert.equal(sources.length, 1, "the approved PDF is the only source in the library");
      assert.match(sources[0]?.origin ?? "", /found_by: suggest/);
    } finally {
      store.close();
      evidence.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // --- 22.6 ----------------------------------------------------------------

  it("22.6 listening hides the transcript until the answer", async () => {
    const { dir, paths } = tempDataDir("learning-os-s161-listening-");
    const segmentId = "listening-161";
    const transcriptSource = "transcript-161";
    const transcript = "Tidal turbines stand on the sea floor and turn with the moving water.";
    const target: Target = {
      targetId: "listen-161",
      statement: "Ouça o trecho e escreva a frase pedida, com a legenda fechada.",
      domainId: LANGUAGE_EN_ID,
      domainVersion: languageEnPack.version,
      retention: "consultar",
      requiredSlots: ["closed_production"],
      hiddenCues: [],
      publicParameters: { kind: "listening", segmentId, itemId: "listen-161" },
    };

    const evidence = new SqliteEvidenceStore(paths.evidenceDb);
    const learner = new SqliteLearnerStore(paths.learnerDb);
    try {
      evidence.addSource({
        sourceId: transcriptSource,
        hash: "sha256:transcript-161",
        role: "primary",
        authority: 1,
        lineage: "independent",
        title: "Palestra — transcrição",
      });
      evidence.addBlocks(transcriptSource, [
        { blockId: "b-1", locator: "00:45–00:52", verbatim: transcript, extractionConfidence: "high" },
        {
          blockId: "b-2",
          locator: "00:52–01:02",
          verbatim: "The strongest currents arrive twice a day.",
          extractionConfidence: "high",
        },
      ]);
      evidence.addListeningSegment({
        segmentId,
        lang: "en",
        url: "https://www.youtube.com/watch?v=abc123",
        startSec: 45,
        endSec: 150,
        title: "Tidal power",
        level: "B1",
        transcriptSourceId: transcriptSource,
      });
      evidence.addListeningItems([
        {
          itemId: "listen-161",
          segmentId,
          prompt: "Ditado: escreva a frase que você ouve entre 00:45 e 00:52.",
          key: { answer: transcript },
          quote: transcript,
        },
      ]);
      setListeningKeyResolver(listeningKeyResolver(evidence));

      const harness = Harness.begin(languageEnPack, learner, "s161-escuta", target);
      harness.acceptTurn({
        phase: "Target",
        actionKind: "read",
        instruction: "Ouça o trecho antes de responder.",
        sourceVisibility: "visible",
        hintLevel: "none",
        diagnosis: null,
      });
      harness.acceptTurn({
        phase: "Input",
        actionKind: "attempt",
        instruction: "Responda com a legenda fechada.",
        sourceVisibility: "visible",
        hintLevel: "none",
        diagnosis: null,
      });
      writeHarnessState(paths, "Diagnose", "hidden", "s161-escuta", target.targetId);

      const before = loadView(paths, "idiomas.escuta", { now: NOW, id: segmentId }) as unknown as IdiomasEscutaView;
      assert.equal(before.answered, false);
      assert.equal(before.transcript, null, "no transcript before the answer");
      assert.equal(JSON.stringify(before).includes(transcript), false, "the transcript text is not in the payload");

      harness.submitAttempt(transcript);
    } finally {
      setListeningKeyResolver(null);
      learner.close();
      evidence.close();
    }

    try {
      const after = loadView(paths, "idiomas.escuta", { now: NOW, id: segmentId }) as unknown as IdiomasEscutaView;
      assert.equal(after.answered, true);
      assert.ok(after.transcript, "the transcript appears after the answer");
      const marked = after.transcript.blocks.filter((block) => block.marked);
      assert.equal(marked.length, 1, "only the block that supports the answer is marked");
      assert.equal(marked[0]?.locator, "00:45–00:52");
      assert.equal(after.supportingQuote, transcript);
      assert.equal(
        after.transcript.blocks.find((block) => block.blockId === "b-2")?.marked,
        false,
        "the other transcript block stays unmarked",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // --- 22.7 ----------------------------------------------------------------

  it("22.7 Aprofundar stays locked for non-fluent subjects", async () => {
    const { dir, paths } = tempDataDir("learning-os-s161-aprofundar-");
    try {
      const unlockable = fluentTarget("s161-unlocked");
      const incomplete = fluentTarget("s161-incomplete");
      const locked = consultTarget("s161-locked");
      const catalog = { targets: [locked, incomplete, unlockable], courses: [] };

      const learner = new SqliteLearnerStore(paths.learnerDb);
      try {
        learner.save(
          exercise("s161-unlocked", unlockable, {
            slots: ["closed_production", "new_item_execution", "later_retrieval"],
          }),
        );
        learner.save(exercise("s161-incomplete", incomplete, { slots: ["closed_production"] }));
        learner.save(exercise("s161-locked", locked, { slots: ["closed_production"] }));
      } finally {
        learner.close();
      }

      const view = loadView(paths, "aprofundar", { now: NOW, catalog }) as AprofundarView;
      assert.equal(view.area, "aprofundar");
      assert.equal(view.selected, unlockable.targetId, "the first unlocked subject opens by default");

      const open = view.subjects.find((subject) => subject.targetId === unlockable.targetId);
      assert.ok(open);
      assert.equal(open.unlocked, true);
      assert.equal(open.comparisonOpen, true);
      assert.ok(open.actions.some((action) => action.command === `/deepen ${unlockable.targetId}`));

      for (const [id, reason] of [
        [locked.targetId, /fluente|slots|em estudo/],
        [incomplete.targetId, /fluente|slots/],
      ] as const) {
        const subject = view.subjects.find((candidate) => candidate.targetId === id);
        assert.ok(subject, `${id} is listed`);
        assert.equal(subject.unlocked, false);
        assert.equal(subject.comparisonOpen, false);
        assert.match(subject.reason ?? "", reason);
        assert.equal(
          subject.actions.some((action) => action.command.startsWith(`/deepen ${id}`)),
          false,
          `${id} never opens a comparison`,
        );
      }

      // The same gate the core uses: non-fluent and incomplete fluent both stay locked.
      assert.equal(deepenUnlocked(locked, ["closed_production"]), false);
      assert.equal(deepenUnlocked(incomplete, ["closed_production"]), false);
      assert.equal(deepenUnlocked(unlockable, ["closed_production", "new_item_execution", "later_retrieval"]), true);

      const aprofundar = (await import(
        new URL("../../web/public/areas/aprofundar.js", import.meta.url).href
      )) as AprofundarModule;
      const body = fakeNode("div");
      const sent: string[] = [];
      aprofundar.renderAprofundar(view, body, (value) => sent.push(value), fakeDocument());

      assert.equal(buttonsByText(body, "Comparar fontes").length, 1, "only the unlocked subject offers a comparison");
      assert.match(textOf(body), /s161-locked/);
      assert.match(textOf(body), /acertar sem ajuda e com a fonte fechada/);
      assert.doesNotMatch(textOf(body), /fluente/iu, "the internal retention word stays hidden");
      assert.deepEqual(sent, []);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // --- 22.8 ----------------------------------------------------------------

  it("22.8 every new web route is classified", () => {
    const classified = [
      { method: "GET", pattern: "/api/notebook/export", access: "read", closure: "view" },
      { method: "GET", pattern: "/api/view/study.current", access: "read", closure: "view" },
      { method: "GET", pattern: "/api/config/features", access: "config", closure: "none" },
      { method: "POST", pattern: "/api/config/features", access: "config", closure: "none" },
    ] as const;
    for (const expected of classified) {
      const route = WEB_ROUTES.find(
        (candidate) => candidate.method === expected.method && candidate.pattern === expected.pattern,
      );
      assert.deepEqual(route, expected, `${expected.method} ${expected.pattern} is classified`);
    }

    // The 20.x audit, re-asserted: no duplicate row, every GET is read-only with
    // a closure, every action goes through Pi and only the config exception writes.
    const seen = new Set<string>();
    for (const route of WEB_ROUTES) {
      const key = `${route.method} ${route.pattern}`;
      assert.equal(seen.has(key), false, `${key} is registered once`);
      seen.add(key);
      if (route.access === "config") {
        assert.ok(route.pattern.startsWith("/api/config/"), `${key} is the documented config exception`);
        assert.equal(route.closure, "none", `${key} carries no source material`);
        continue;
      }
      if (route.method === "GET") {
        assert.equal(route.access, "read", `${key} is read-only`);
        assert.notEqual(route.closure, undefined);
      } else {
        assert.equal(route.access, "pi", `${key} reaches Pi`);
        assert.ok(
          route.pattern === "/api/input" ||
            route.pattern === "/api/session/new" ||
            route.pattern === "/api/abort" ||
            route.pattern === "/api/scan" ||
            route.pattern === "/api/concurso/edital" ||
            route.pattern === "/api/upload" ||
            route.pattern === "/api/ui-response",
          `${key} is a Pi action`,
        );
        assert.equal(route.closure, "none");
      }
    }
    assert.deepEqual(
      WEB_ROUTES.filter((route) => route.closure === "gated")
        .map((route) => route.pattern)
        .sort(),
      ["/api/figure/:assetId", "/api/source/:sourceId/page/:page.png"],
      "the source bytes are the only closure-gated GETs",
    );

    // Every V3.2 area is a classified view, never a new write route.
    for (const area of [
      "estudar.capitulos",
      "estudar.investigar",
      "caderno",
      "inicio",
      "config.rotina",
      "config.backups",
      "config.perfis",
      "config.orcamento",
      "progresso.estudo",
      "progresso.concursos",
      "idiomas",
      "idiomas.sessao",
      "idiomas.escuta",
      "aprofundar",
      "study.current",
    ]) {
      assert.equal(isViewArea(area), true, `${area} is a classified view area`);
    }
  });
});

function fluentTarget(targetId: string): Target {
  return {
    targetId,
    statement: `Comparar as fontes de ${targetId}.`,
    domainId: "reading.generic",
    domainVersion: "1.0.0",
    retention: "fluente",
    requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
    hiddenCues: [],
    publicParameters: { sourceId: SOURCE_ID, chapterOrd: 1, category: "reconhecer", itemId: "livro-cap1-1" },
    discipline: "Difração",
    sourceIds: [SOURCE_ID],
  };
}

function consultTarget(targetId: string): Target {
  return {
    ...fluentTarget(targetId),
    retention: "consultar",
    requiredSlots: ["closed_production"],
  };
}
