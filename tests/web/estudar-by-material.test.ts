/**
 * S-211 — Estudar by material: continue where you left off, one conversation
 * per material (ADR-020 §4).
 *
 * The tests drive the two pure surfaces the page uses: the `estudar.capitulos`
 * builder (continue cards) and the `estudar.js` renderers, plus the pure
 * `app.js` helpers that map a material to one opening plan and to one keyed
 * conversation stream. The fixture holds three sources so the tests can prove
 * that the first two materials are listed and the third is not, and that one
 * material's side column never carries the other's attempts or gaps.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import type { Attempt, ExerciseState, Phase, ScheduleEntry, SlotKind, Target } from "../../src/core/types.ts";
import type { CatalogSet } from "../../src/packs/catalog.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { ensureProfile, type ProfilePaths, profilePaths } from "../../src/state/profiles.ts";
import { type EstudarCapitulosView, estudarCapitulos } from "../../web/views/estudar.ts";
import { materialHistoryView } from "../../web/views/material-history.ts";
import {
  createDom,
  type DomShim,
  type ShimDocument,
  type ShimElement,
  ShimEventSource,
  type ShimFetch,
  type ShimResponse,
} from "./dom-shim.ts";

/** Readable fakes; never random-looking (S-103/S-131 notes). */
const SOURCE_A = "livro-a";
const SOURCE_B = "livro-b";
const SOURCE_C = "livro-c";
const TITLE_A = "Biologia Geral";
const TITLE_B = "Física Básica";
const TITLE_C = "Química Geral";
const NOW = new Date("2026-12-12T12:00:00.000Z");

const TARGET_A = targetOf(SOURCE_A, 1, TITLE_A, { skills: ["fotossintese"], prompt: "Pergunta do material A" });
const TARGET_B = targetOf(SOURCE_B, 1, TITLE_B, { skills: ["termodinamica"], prompt: "Pergunta do material B" });
const TARGET_C = targetOf(SOURCE_C, 1, TITLE_C, { prompt: "Pergunta do material C" });

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  href: string;
  value: string;
  hidden: boolean;
  attrs: Record<string, string>;
  children: FakeNode[];
  listeners: Record<string, (() => void)[]>;
  append(...nodes: FakeNode[]): void;
  replaceChildren(...nodes: FakeNode[]): void;
  setAttribute(name: string, value: string): void;
  addEventListener(type: string, listener: () => void): void;
  dispatch(type: string): void;
}

interface FakeDocument {
  createElement(tag: string): FakeNode;
}

interface EstudarModule {
  renderContinue(
    view: EstudarCapitulosView,
    container: FakeNode,
    document: FakeDocument,
    handlers?: { open?: (source: unknown) => void; concursos?: () => void },
  ): void;
  renderMaterialSide(
    history: unknown,
    container: FakeNode,
    document: FakeDocument,
    handlers?: { historyHash?: string },
  ): void;
}

interface AppModule {
  initialState(): Record<string, unknown>;
  reduce(state: Record<string, unknown>, event: Record<string, unknown>): Record<string, unknown>;
  materialOpeningPlan(source: unknown): {
    sourceId: string;
    sessionId: string | null;
    hash: string;
    header: string;
    newSession: boolean;
    clearStream: boolean;
    conversation: "resume" | "fresh";
    command: string;
  };
  estudarMaterialId(hash: string): string | null;
  estudarMaterialHash(sourceId: string): string;
  clearMaterialStream(streams: Map<string, unknown>, sourceId: string): Map<string, unknown>;
  applyMaterialRecord(
    streams: Map<string, unknown>,
    sourceId: string,
    record: Record<string, unknown>,
  ): Map<string, unknown>;
  materialTranscript(streams: Map<string, unknown>, sourceId: string): { role: string; text: string }[];
}

interface Fixture {
  dataDir: string;
  paths: ProfilePaths;
  targets: Target[];
  catalog: CatalogSet;
  cleanup(): void;
}

const ESTUDAR_URL = new URL("../../web/public/areas/estudar.js", import.meta.url).href;
const APP_URL = new URL("../../web/public/app.js", import.meta.url).href;
const MATERIAL_URL = new URL("../../web/public/shell/material.js", import.meta.url).href;
const STREAM_URL = new URL("../../web/public/shell/stream.js", import.meta.url).href;

let cachedEstudar: Promise<EstudarModule> | null = null;
let cachedApp: Promise<AppModule> | null = null;
let cachedMaterial: Promise<MaterialModule> | null = null;
let cachedStream: Promise<StreamModule> | null = null;

interface MaterialModule {
  materialStream(streams: Map<string, unknown>, sourceId: string): Record<string, unknown> | null;
  storeMaterialStream(
    streams: Map<string, unknown>,
    sourceId: string,
    next: Record<string, unknown>,
  ): Map<string, unknown>;
  clearMaterialStream(streams: Map<string, unknown>, sourceId: string): Map<string, unknown>;
  materialTranscript(streams: Map<string, unknown>, sourceId: string): { role: string; text: string }[];
  createMaterialController(runtime: Record<string, unknown>): {
    openMaterial(source: unknown): Promise<void>;
  };
}

interface StreamModule {
  attachStream(runtime: Record<string, unknown>): { stream: unknown; loadWidget(): Promise<void> };
  applyPiRecord(state: Record<string, unknown>, record: Record<string, unknown>): Record<string, unknown>;
  learnerTranscript(state: Record<string, unknown>): {
    visible: { role: string; text: string }[];
    technical: unknown[];
  };
}

function loadEstudar(): Promise<EstudarModule> {
  if (cachedEstudar === null) cachedEstudar = import(ESTUDAR_URL) as Promise<EstudarModule>;
  return cachedEstudar;
}

function loadApp(): Promise<AppModule> {
  if (cachedApp === null) cachedApp = import(APP_URL) as Promise<AppModule>;
  return cachedApp;
}

function loadMaterial(): Promise<MaterialModule> {
  if (cachedMaterial === null) cachedMaterial = import(MATERIAL_URL) as Promise<MaterialModule>;
  return cachedMaterial;
}

function loadStream(): Promise<StreamModule> {
  if (cachedStream === null) cachedStream = import(STREAM_URL) as Promise<StreamModule>;
  return cachedStream;
}

function fakeNode(tag: string): FakeNode {
  return {
    tag,
    className: "",
    textContent: "",
    href: "",
    value: "",
    hidden: false,
    attrs: {},
    children: [],
    listeners: {},
    append(...nodes: FakeNode[]): void {
      this.children.push(...nodes);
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

interface StreamRuntime extends Record<string, unknown> {
  token: string;
  document: ShimDocument;
  window: DomShim["window"];
  conversation: ShimElement;
  currentArea: string;
  state: Record<string, unknown>;
  studyMaterialId: string | null;
  materialStreams: Map<string, unknown>;
  materialIndex: unknown;
  routed: string | null;
  activeSessionView: unknown;
  requestedSources: unknown[];
  sourceUrl(path: string): string;
  fetch: ShimFetch;
  render(): void;
  renderSources(): void;
  renderContext(): void;
  renderWidget(): void;
  refreshStudy(): Promise<void>;
  refreshExam(): Promise<void>;
  showConversation(): void;
  send(text: string): Promise<void>;
  notifyLocally(message: string, type?: string): void;
  showArea(area: string): void;
  setConnection(text: string): void;
  loadPendingDialogs(): Promise<void>;
  dialogs: { enqueue(record: unknown): void; close(): void };
  header: { updateModelChip(): void };
  headerState: Record<string, unknown>;
  cancelButton: { hidden: boolean };
  sessionCrumbLabel: { textContent: string };
  sessionCrumb: { hidden: boolean };
  backToConcursos: { hidden: boolean };
  materialHomeHost: { hidden: boolean; replaceChildren(): void };
  materialSideHost: { hidden: boolean; replaceChildren(): void };
  materialStream: MaterialModule["materialStream"];
  storeMaterialStream: MaterialModule["storeMaterialStream"];
}

function reply(status: number, payload: unknown): ShimResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  };
}

function createStreamRuntime(options: {
  state: Record<string, unknown>;
  studyMaterialId: string | null;
  fetch: ShimFetch;
  material: MaterialModule;
}): { dom: DomShim; runtime: StreamRuntime } {
  const dom = createDom({ href: "http://127.0.0.1:9/?t=s279-web", hash: "#/estudar" });
  const main = dom.document.createElement("main");
  main.id = "main-column";
  const conversation = dom.document.createElement("section");
  conversation.id = "conversation";
  main.append(conversation);
  dom.document.body.append(main);
  const runtime: StreamRuntime = {
    token: "s279-web",
    document: dom.document,
    window: dom.window,
    conversation,
    currentArea: "estudar",
    state: options.state,
    studyMaterialId: options.studyMaterialId,
    materialStreams: new Map(),
    materialIndex: null,
    routed: null,
    activeSessionView: null,
    requestedSources: [],
    sourceUrl: (path) => `${path}?t=s279-web`,
    fetch: options.fetch,
    render: () => undefined,
    renderSources: () => undefined,
    renderContext: () => undefined,
    renderWidget: () => undefined,
    refreshStudy: async () => undefined,
    refreshExam: async () => undefined,
    showConversation: () => undefined,
    send: async () => undefined,
    notifyLocally: () => undefined,
    showArea: () => undefined,
    setConnection: () => undefined,
    loadPendingDialogs: async () => undefined,
    dialogs: { enqueue: () => undefined, close: () => undefined },
    header: { updateModelChip: () => undefined },
    headerState: {},
    cancelButton: { hidden: true },
    sessionCrumbLabel: { textContent: "" },
    sessionCrumb: { hidden: true },
    backToConcursos: { hidden: true },
    materialHomeHost: { hidden: true, replaceChildren: () => undefined },
    materialSideHost: { hidden: true, replaceChildren: () => undefined },
    materialStream: options.material.materialStream,
    storeMaterialStream: options.material.storeMaterialStream,
  };
  return { dom, runtime };
}

function messageEnd(text: string): Record<string, unknown> {
  return {
    type: "message_end",
    message: { role: "assistant", content: [{ type: "text", text }] },
  };
}

function textOf(node: FakeNode): string {
  return [node.textContent, ...node.children.map(textOf)].join(" ");
}

function targetOf(
  sourceId: string,
  ord: number,
  discipline: string,
  options: { skills?: string[]; prompt?: string; requiredSlots?: SlotKind[] } = {},
): Target {
  return {
    targetId: `${sourceId}-cap${ord}`,
    statement: `Aplicar o capítulo ${ord} de ${discipline}`,
    domainId: "reading.generic",
    domainVersion: "1.0.0",
    retention: "fluente",
    requiredSlots: options.requiredSlots ?? ["closed_production"],
    hiddenCues: [],
    publicParameters: {
      sourceId,
      chapterOrd: ord,
      category: "aplicar",
      prompt: options.prompt ?? `Pergunta do capítulo ${ord}`,
    },
    discipline,
    sourceIds: [sourceId],
    skills: options.skills ?? [],
  };
}

function attempt(sessionId: string, target: Target, createdAt: string, production: string, ok: boolean): Attempt {
  return {
    attemptId: `${sessionId}-${createdAt}`,
    targetId: target.targetId,
    sessionId,
    phase: "ClosedAttempt",
    itemId: target.targetId,
    production,
    values: {},
    sourceVisibility: "hidden",
    hintLevel: "none",
    verification: { ok, fields: [], failedFields: [] },
    ...(ok ? {} : { diagnosis: "sem_modelo" }),
    createdAt,
  };
}

function exercise(
  sessionId: string,
  target: Target,
  phase: Phase,
  options: { attempts?: Attempt[]; slots?: SlotKind[]; schedule?: ScheduleEntry } = {},
): ExerciseState {
  return {
    sessionId,
    target,
    phase,
    sourceVisibility: "hidden",
    hintLevel: "none",
    currentItem: { itemId: target.targetId, publicParameters: target.publicParameters, kind: "original" },
    attempts: options.attempts ?? [],
    slots: (options.slots ?? []).map((slot) => ({
      targetId: target.targetId,
      slot,
      attemptId: `${sessionId}-${slot}`,
      filledAt: "2026-12-12T09:00:00.000Z",
    })),
    violations: [],
    lastDiagnosis: null,
    schedule: options.schedule ?? null,
    itemTainted: false,
    retrievalSessionId: null,
    rejectionStreak: 0,
    mode: "study",
    deadlineAt: null,
    submittedAt: null,
  };
}

/** Seven attempts on A so the side column has to keep only the last five. */
function attemptsOfA(): Attempt[] {
  return Array.from({ length: 6 }, (_, index) =>
    attempt("s-a", TARGET_A, `2026-12-12T09:0${index}:00.000Z`, `Resposta A ${index}`, index === 0),
  );
}

function makeFixture(): Fixture {
  const dataDir = mkdtempSync(join(tmpdir(), "learning-os-estudar-by-material-"));
  const paths = profilePaths(dataDir, "default");
  ensureProfile(paths);
  writeFileSync(join(dataDir, "active-profile"), "default\n", "utf8");

  const targets = [TARGET_A, TARGET_B, TARGET_C];

  const evidence = new SqliteEvidenceStore(paths.evidenceDb);
  try {
    for (const [sourceId, title] of [
      [SOURCE_A, TITLE_A],
      [SOURCE_B, TITLE_B],
      [SOURCE_C, TITLE_C],
    ] as const) {
      evidence.addSource({
        sourceId,
        hash: `sha256:${sourceId}`,
        role: "primary",
        authority: 1,
        lineage: "independent",
        title,
        pages: 20,
      });
      evidence.setChapters(sourceId, [
        { ord: 1, title: `Capítulo ${title}`, startPage: 1, endPage: 10, origin: "manual" },
      ]);
    }
  } finally {
    evidence.close();
  }

  const learner = new SqliteLearnerStore(paths.learnerDb);
  try {
    learner.save(
      exercise("s-a", TARGET_A, "ClosedAttempt", {
        attempts: attemptsOfA(),
      }),
    );
    learner.save(
      exercise("s-b", TARGET_B, "Gate", {
        attempts: [attempt("s-b", TARGET_B, "2026-12-12T11:00:00.000Z", "Resposta B", true)],
        slots: ["closed_production"],
        schedule: {
          targetId: TARGET_B.targetId,
          question: "Pergunta do material B",
          dueAt: "2026-12-12T08:00:00.000Z",
          retrievals: 0,
          archived: false,
        },
      }),
    );
    learner.appendGapEvent({
      at: "2026-12-12T09:30:00.000Z",
      kind: "opened",
      skill: "fotossintese",
      diagnosis: "sem_modelo",
      reason: "exam_diagnostic",
      attemptIds: ["s-a-2026-12-12T09:00:00.000Z"],
    });
    learner.appendGapEvent({
      at: "2026-12-12T11:30:00.000Z",
      kind: "opened",
      skill: "termodinamica",
      diagnosis: "sem_modelo",
      reason: "exam_diagnostic",
      attemptIds: ["s-b-2026-12-12T11:00:00.000Z"],
    });
  } finally {
    learner.close();
  }

  return {
    dataDir,
    paths,
    targets,
    catalog: { targets, courses: [] },
    cleanup(): void {
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

function withDatabases<T>(fixture: Fixture, run: (learner: DatabaseSync, evidence: DatabaseSync) => T): T {
  const learner = new DatabaseSync(fixture.paths.learnerDb, { readOnly: true });
  const evidence = new DatabaseSync(fixture.paths.evidenceDb, { readOnly: true });
  try {
    return run(learner, evidence);
  } finally {
    learner.close();
    evidence.close();
  }
}

function continueView(fixture: Fixture): EstudarCapitulosView {
  return withDatabases(fixture, (learner, evidence) =>
    estudarCapitulos(evidence, learner, fixture.targets, { now: NOW, timeZone: "UTC" }),
  );
}

describe("S-211 — Estudar by material", () => {
  it("Estudar lists one continue card per material with work in progress", async () => {
    const fixture = makeFixture();
    try {
      const view = continueView(fixture);

      assert.equal(view.continueCards.length, 2, "only the two materials with unfinished work or a due review");
      assert.deepEqual(
        view.continueCards.map((card) => card.sourceId),
        [SOURCE_B, SOURCE_A],
        "newest activity first",
      );

      const cardA = view.continueCards.find((card) => card.sourceId === SOURCE_A);
      assert.ok(cardA !== undefined);
      assert.equal(cardA.title, TITLE_A);
      assert.deepEqual(cardA.chapter, { ord: 1, title: `Capítulo ${TITLE_A}` });
      assert.deepEqual(cardA.progress, { met: 0, total: 1 });
      assert.equal(cardA.reviewsToday, 0);
      assert.equal(cardA.sessionId, "s-a", "the unfinished exercise is what 'Continuar' resumes");

      const cardB = view.continueCards.find((card) => card.sourceId === SOURCE_B);
      assert.ok(cardB !== undefined);
      assert.deepEqual(cardB.progress, { met: 1, total: 1 });
      assert.equal(cardB.reviewsToday, 1, "the due review belongs to this material only");
      assert.equal(cardB.sessionId, null);
      assert.equal(
        view.continueCards.some((card) => card.sourceId === SOURCE_C),
        false,
        "a material with no attempt and no due review has no continue card",
      );

      const estudar = await loadEstudar();
      const body = fakeNode("div");
      const opened: unknown[] = [];
      estudar.renderContinue(view, body, fakeDocument(), { open: (source) => opened.push(source) });

      const cards = allNodes(body).filter((node) => node.className.split(/\s+/).includes("estudar-continue-card"));
      assert.equal(cards.length, 2);
      const first = cards[0];
      assert.ok(first !== undefined);
      const firstText = textOf(first);
      assert.match(firstText, new RegExp(TITLE_B));
      assert.match(firstText, /1 revisão hoje/u);
      assert.match(firstText, /1 de 1 objetivos/u);

      const open = allNodes(first).find((node) => node.tag === "button" && node.textContent === "Continuar");
      assert.ok(open !== undefined);
      open.dispatch("click");
      assert.equal(opened.length, 1);
      assert.equal((opened[0] as { sourceId: string }).sourceId, SOURCE_B);

      const shelf = allNodes(body).filter((node) => node.className.split(/\s+/).includes("estudar-choose-row"));
      assert.equal(shelf.length, 3, "Escolher outro material lists the whole shelf");
    } finally {
      fixture.cleanup();
    }
  });

  it("opening a material with a stored session resumes it", async () => {
    const fixture = makeFixture();
    try {
      const view = continueView(fixture);
      const sourceA = view.sources.find((source) => source.sourceId === SOURCE_A);
      assert.ok(sourceA !== undefined);
      assert.equal(sourceA.resumeSessionId, "s-a");

      const app = await loadApp();
      const plan = app.materialOpeningPlan(sourceA);
      assert.equal(plan.command, "/study-resume s-a", "the stored session is resumed, not reopened");
      assert.equal(plan.sessionId, "s-a");
      assert.equal(plan.conversation, "resume");
      assert.equal(plan.clearStream, false, "resuming keeps the visible conversation");
      assert.equal(plan.newSession, false);
      assert.equal(plan.hash, `#/estudar/${SOURCE_A}`);
      assert.equal(plan.header, `Estudar › ${TITLE_A}`);
      assert.equal(app.estudarMaterialId(plan.hash), SOURCE_A);
    } finally {
      fixture.cleanup();
    }
  });

  it("opening a material without a session starts one and sends study for it", async () => {
    const fixture = makeFixture();
    try {
      const view = continueView(fixture);
      const sourceC = view.sources.find((source) => source.sourceId === SOURCE_C);
      assert.ok(sourceC !== undefined);
      assert.equal(sourceC.resumeSessionId, null);

      const app = await loadApp();
      const plan = app.materialOpeningPlan(sourceC);
      assert.equal(plan.command, `/study ${SOURCE_C}`);
      assert.equal(plan.sessionId, null);
      assert.equal(plan.conversation, "fresh");
      assert.equal(plan.clearStream, true, "without a stored session the visible stream starts empty");
      assert.equal(plan.hash, `#/estudar/${SOURCE_C}`, "the URL names the material");
      assert.equal(plan.header, `Estudar › ${TITLE_C}`);
      assert.equal(app.estudarMaterialHash(SOURCE_C), plan.hash);
      assert.equal(app.estudarMaterialId(plan.hash), SOURCE_C);

      const streams = app.clearMaterialStream(new Map(), plan.sourceId);
      assert.deepEqual(app.materialTranscript(streams, plan.sourceId), [], "a fresh material starts with no messages");
    } finally {
      fixture.cleanup();
    }
  });

  it("switching material does not show the other material's messages", async () => {
    const app = await loadApp();
    const messageOf = (text: string) => ({
      type: "message_end",
      message: { role: "assistant", content: [{ type: "text", text }] },
    });

    let streams: Map<string, unknown> = new Map();
    streams = app.clearMaterialStream(streams, SOURCE_A);
    streams = app.applyMaterialRecord(streams, SOURCE_A, messageOf("MENSAGEM DO MATERIAL A"));
    assert.deepEqual(
      app.materialTranscript(streams, SOURCE_A).map((entry) => entry.text),
      ["MENSAGEM DO MATERIAL A"],
    );
    assert.deepEqual(app.materialTranscript(streams, SOURCE_B), [], "A's message is never in B's pane");

    streams = app.clearMaterialStream(streams, SOURCE_B);
    streams = app.applyMaterialRecord(streams, SOURCE_B, messageOf("MENSAGEM DO MATERIAL B"));
    assert.deepEqual(
      app.materialTranscript(streams, SOURCE_B).map((entry) => entry.text),
      ["MENSAGEM DO MATERIAL B"],
    );
    assert.deepEqual(
      app.materialTranscript(streams, SOURCE_A).map((entry) => entry.text),
      ["MENSAGEM DO MATERIAL A"],
      "coming back to A keeps A's conversation and no message of B",
    );
    assert.equal(app.estudarMaterialId("#/estudar/livro-b"), SOURCE_B);
    assert.equal(app.estudarMaterialId("#/estudar"), null);
  });

  it("the side column shows only this material's attempts and gaps", async () => {
    const fixture = makeFixture();
    try {
      const historyA = withDatabases(fixture, (learner, evidence) =>
        materialHistoryView(
          evidence,
          learner,
          fixture.catalog,
          {
            phase: "ClosedAttempt",
            sourceVisibility: "visible",
            sessionId: "s-a",
            targetId: TARGET_A.targetId,
            updatedAt: NOW.toISOString(),
          },
          { sourceId: SOURCE_A },
        ),
      );
      const historyB = withDatabases(fixture, (learner, evidence) =>
        materialHistoryView(
          evidence,
          learner,
          fixture.catalog,
          {
            phase: "Gate",
            sourceVisibility: "visible",
            sessionId: "s-b",
            targetId: TARGET_B.targetId,
            updatedAt: NOW.toISOString(),
          },
          { sourceId: SOURCE_B },
        ),
      );

      assert.equal(historyA.gaps.length, 1);
      assert.equal(historyA.gaps[0]?.skill, "fotossintese");
      assert.equal(historyB.gaps[0]?.skill, "termodinamica");

      const estudar = await loadEstudar();
      const body = fakeNode("div");
      estudar.renderMaterialSide(historyA, body, fakeDocument());

      const text = textOf(body);
      assert.match(text, /Pergunta do material A/);
      assert.equal(text.includes("Pergunta do material B"), false, "B's attempt never reaches A's side column");
      assert.match(text, /fotossintese/);
      assert.equal(text.includes("termodinamica"), false, "B's gap never reaches A's side column");

      const attempts = allNodes(body).filter((node) =>
        node.className.split(/\s+/).includes("estudar-material-attempt"),
      );
      assert.ok(attempts.length <= 3, "the side column shows at most three attempt lines");
      assert.equal(attempts.length, 1, "the repeated wrong attempts collapse into one line");
      assert.ok(
        attempts.some((node) => node.textContent === "Pergunta do material A · errado · 5×"),
        "repeated attempts keep their count on one line",
      );
      assert.equal(
        allNodes(body).some((node) => node.className.split(/\s+/).includes("estudar-material-attempt-extra")),
        false,
        "no hidden placeholder rows are kept for old row counts",
      );

      const link = allNodes(body).find((node) => node.tag === "a" && node.textContent === "ver histórico completo");
      assert.ok(link !== undefined, "the side column links to the full history");
      assert.equal(link.href, `#/biblioteca/${SOURCE_A}`);
      assert.equal(link.attrs["data-tab"], "historico");
    } finally {
      fixture.cleanup();
    }
  });

  it("a Pi record never changes the page's source visibility", async () => {
    const app = await loadApp();
    const material = await loadMaterial();
    const stream = await loadStream();
    let state = app.initialState();
    state = app.reduce(state, { type: "visibility", sourceVisibility: "visible" });
    const { dom, runtime } = createStreamRuntime({
      state,
      studyMaterialId: SOURCE_A,
      fetch: async () => reply(404, {}),
      material,
    });
    const globals = globalThis as unknown as Record<string, unknown>;
    const previousEventSource = globals["EventSource"];
    globals["EventSource"] = dom.window.EventSource;
    try {
      stream.attachStream(runtime);
      const eventSource = ShimEventSource.instances.at(-1);
      assert.ok(eventSource !== undefined);
      eventSource.emit("visibility", { sourceVisibility: "visible" });
      for (const text of ["PRIMEIRA", "SEGUNDA"]) {
        eventSource.emit("pi", {
          type: "message_start",
          message: { role: "assistant", content: [{ type: "text", text: "" }] },
        });
        eventSource.emit("pi", messageEnd(text));
      }
      assert.equal(runtime.state["sourceVisibility"], "visible", "a Pi record never changes source visibility");
      assert.deepEqual(
        material.materialTranscript(runtime.materialStreams, SOURCE_A).map((entry) => entry.text),
        ["PRIMEIRA", "SEGUNDA"],
        "the records still reach the material's conversation",
      );

      eventSource.emit("pi", {
        type: "source",
        elements: [{ kind: "page", sourceId: SOURCE_A, page: 1, src: "/api/source/a/page/1.png" }],
      });
      assert.equal(
        (runtime.state["sourceElements"] as unknown[]).length,
        1,
        "source elements still come from Pi records while visible",
      );

      eventSource.emit("visibility", { sourceVisibility: "hidden" });
      assert.equal(runtime.state["sourceVisibility"], "hidden");
      assert.deepEqual(runtime.state["sourceElements"], [], "closing the source drops its elements");
      const materialState = material.materialStream(runtime.materialStreams, SOURCE_A) ?? {};
      runtime.materialStreams = material.storeMaterialStream(runtime.materialStreams, SOURCE_A, {
        ...materialState,
        sourceVisibility: "visible",
      });
      eventSource.emit("pi", messageEnd("TERCEIRA"));
      assert.equal(runtime.state["sourceVisibility"], "hidden", "a Pi record never reopens a source the server closed");
      assert.deepEqual(runtime.state["sourceElements"], [], "elements stay dropped while hidden");
    } finally {
      if (previousEventSource === undefined) delete globals["EventSource"];
      else globals["EventSource"] = previousEventSource;
    }
  });

  it("messages received before the opening request do not move to the new material", async () => {
    const app = await loadApp();
    const material = await loadMaterial();
    const stream = await loadStream();
    const gates: { started: () => void; release: () => void } = {
      started: () => undefined,
      release: () => undefined,
    };
    const requestStarted = new Promise<void>((resolve) => {
      gates.started = resolve;
    });
    const release = new Promise<void>((resolve) => {
      gates.release = resolve;
    });
    const fetchStub: ShimFetch = async (input) => {
      const url = new URL(typeof input === "string" ? input : input.href, "http://127.0.0.1:9/");
      if (url.pathname === "/api/session/new") {
        gates.started();
        await release;
        return reply(200, { ok: true, cancelled: false, newSession: false });
      }
      if (url.pathname === "/api/input") return reply(200, {});
      return reply(404, {});
    };
    const { dom, runtime } = createStreamRuntime({
      state: app.initialState(),
      studyMaterialId: null,
      fetch: fetchStub,
      material,
    });
    const globals = globalThis as unknown as Record<string, unknown>;
    const previousEventSource = globals["EventSource"];
    globals["EventSource"] = dom.window.EventSource;
    try {
      const controller = material.createMaterialController(runtime);
      stream.attachStream(runtime);
      const eventSource = ShimEventSource.instances.at(-1);
      assert.ok(eventSource !== undefined);

      eventSource.emit("pi", messageEnd("ANTES DO PEDIDO"));
      assert.deepEqual(
        stream.learnerTranscript(runtime.state).visible.map((entry) => entry.text),
        ["ANTES DO PEDIDO"],
        "the message before the request is in the open conversation",
      );

      const opening = controller.openMaterial({
        sourceId: SOURCE_B,
        title: TITLE_B,
        resumeSessionId: null,
      });
      await requestStarted;
      eventSource.emit("pi", messageEnd("DURANTE A ABERTURA"));
      gates.release();
      await opening;

      assert.equal(runtime.studyMaterialId, SOURCE_B);
      assert.deepEqual(
        material.materialTranscript(runtime.materialStreams, SOURCE_B).map((entry) => entry.text),
        ["DURANTE A ABERTURA"],
        "messages received during the opening enter the new material once and in order",
      );
      const shared = stream.learnerTranscript(runtime.state).visible.map((entry) => entry.text);
      assert.equal(
        shared.includes("ANTES DO PEDIDO"),
        true,
        "the earlier message stays in the conversation that was open",
      );
      assert.equal(shared.includes("DURANTE A ABERTURA"), false, "the opening message does not stay in shared state");
    } finally {
      if (previousEventSource === undefined) delete globals["EventSource"];
      else globals["EventSource"] = previousEventSource;
    }
  });
});
