/**
 * S-272 — the reader follows the block and works without a tutor.
 *
 * Four blocks of eight pages copy the planner's live shape. The bound view
 * draws only its block; an unbound legacy view draws the current block with a
 * "Começar este bloco" card; only a chapter without plan or blocks shows its
 * whole page range. The side column lists blocks whenever they exist.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { before, describe, it } from "node:test";

import type { ExerciseState, Target } from "../../src/core/types.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { ensureProfile, profilePaths } from "../../src/state/profiles.ts";
import { loadView } from "../../web/views.ts";
import {
  createDom,
  type DomShim,
  installDom,
  type ShimDocument,
  type ShimElement,
  type ShimFetch,
  type ShimResponse,
} from "./dom-shim.ts";

const PAGE_HREF = "http://127.0.0.1:9/?t=reader-block-range-272";
const SOURCE_ID = "callister-4-5";
const SOURCE_TITLE = "Callister caps 4-5";

interface StudyBlockLine {
  index: number;
  startPage: number;
  endPage: number;
  title: string | null;
  questions: number;
  answered: number;
  correct: number;
  state: "done" | "current" | "next";
}

interface StudyBlockView {
  index: number;
  count: number;
  startPage: number;
  endPage: number;
  title: string | null;
  readOnly: boolean;
  closing: boolean;
}

interface StudyView {
  area: "study.current";
  target: { targetId: string; statement: string; category: string | null };
  source: { sourceId: string; title: string };
  chapter: { ord: number; title: string; startPage: number; endPage: number };
  phase: string;
  sourceVisible: boolean;
  item: null;
  slots: never[];
  fim: null;
  block: StudyBlockView | null;
  blocks: StudyBlockLine[];
  plan: { origin: "auto" | "tutor"; reason: string | null } | null;
}

interface EstudarModule {
  sourcePages(view: StudyView): number[];
  renderSourceColumn(
    view: StudyView,
    container: ShimElement,
    documentRef: ShimDocument,
    options?: { onCommand?: (command: string) => void; tutorUnavailable?: boolean },
  ): void;
  renderPinnedItem(
    view: StudyView,
    container: ShimElement,
    documentRef: ShimDocument,
    onCommand: (command: string) => void,
  ): void;
  initialState(): unknown;
}

interface ContextModule {
  renderChapterBlocks(view: StudyView, container: ShimElement, documentRef: ShimDocument): ShimElement | null;
  renderContextColumn(
    container: ShimElement,
    area: string,
    state: Record<string, unknown>,
    documentRef: ShimDocument,
  ): ShimElement;
  plainContextForArea(area: string, state: Record<string, unknown>): { lines: string[] };
  contextColumnUseful(area: string, state: Record<string, unknown>): boolean;
}

interface StreamModule {
  applyPiRecord(state: unknown, record: unknown): unknown;
  learnerTranscript(state: unknown): { visible: { role: string; text: string }[] };
}

interface MaterialModule {
  createMaterialController(runtime: unknown): unknown;
}

const ESTUDAR_URL = new URL("../../web/public/areas/estudar.js", import.meta.url).href;
const CONTEXT_URL = new URL("../../web/public/shell/context.js", import.meta.url).href;
const STREAM_URL = new URL("../../web/public/shell/stream.js", import.meta.url).href;
const MATERIAL_URL = new URL("../../web/public/shell/material.js", import.meta.url).href;

let dom: DomShim;
let documentRef: ShimDocument;
let estudar: EstudarModule;
let context: ContextModule;
let stream: StreamModule;
let material: MaterialModule;

before(async () => {
  dom = createDom({ href: PAGE_HREF, hash: `#/estudar/${SOURCE_ID}` });
  installDom(dom);
  documentRef = dom.document;
  estudar = (await import(ESTUDAR_URL)) as EstudarModule;
  context = (await import(CONTEXT_URL)) as ContextModule;
  stream = (await import(STREAM_URL)) as StreamModule;
  material = (await import(MATERIAL_URL)) as MaterialModule;
});

function baseBlocks(): StudyBlockLine[] {
  const starts = [1, 9, 17, 25];
  return starts.map((start, index) => ({
    index,
    startPage: start,
    endPage: start + 7,
    title: null,
    questions: 2,
    answered: 0,
    correct: 0,
    state: index === 0 ? "current" : "next",
  }));
}

function boundBlock(overrides: Partial<StudyBlockView> = {}): StudyBlockView {
  return {
    index: 0,
    count: 4,
    startPage: 1,
    endPage: 8,
    title: null,
    readOnly: false,
    closing: false,
    ...overrides,
  };
}

function studyView(overrides: Partial<StudyView> = {}): StudyView {
  return {
    area: "study.current",
    target: {
      targetId: `${SOURCE_ID}-cap1-reconhecer`,
      statement: "Reconhecer os conceitos do capítulo 1",
      category: "reconhecer",
    },
    source: { sourceId: SOURCE_ID, title: SOURCE_TITLE },
    chapter: { ord: 1, title: "Capítulo 1", startPage: 1, endPage: 32 },
    phase: "Input",
    sourceVisible: true,
    item: null,
    slots: [],
    fim: null,
    block: boundBlock(),
    blocks: baseBlocks(),
    plan: { origin: "auto", reason: null },
    ...overrides,
  };
}

function legacyRealView(): { view: StudyView; cleanup(): void } {
  const dataDir = mkdtempSync(join(tmpdir(), "learning-os-reader-block-range-"));
  const paths = profilePaths(dataDir, "default");
  ensureProfile(paths);
  writeFileSync(join(dataDir, "active-profile"), "default\n", "utf8");
  const target: Target = {
    targetId: `${SOURCE_ID}-cap1-reconhecer`,
    statement: "Reconhecer os conceitos do capítulo 1",
    domainId: "reading.generic",
    domainVersion: "1.0.0",
    retention: "fluente",
    requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
    hiddenCues: [],
    publicParameters: {
      sourceId: SOURCE_ID,
      chapterOrd: 1,
      category: "reconhecer",
      itemId: `${SOURCE_ID}-cap1-reconhecer-1`,
    },
    discipline: SOURCE_TITLE,
    sourceIds: [SOURCE_ID],
  };
  const starts = [1, 9, 17, 25];
  const evidence = new SqliteEvidenceStore(paths.evidenceDb);
  try {
    evidence.addSource({
      sourceId: SOURCE_ID,
      hash: "sha256:callister-4-5",
      role: "primary",
      authority: 1,
      lineage: "independent",
      title: SOURCE_TITLE,
      pages: 32,
    });
    evidence.addBlocks(
      SOURCE_ID,
      starts.map((page) => ({
        blockId: `p${page}-1`,
        locator: `p. ${page}, §1`,
        verbatim: "Trecho do bloco.",
        extractionConfidence: "high",
      })),
    );
    evidence.setChapters(SOURCE_ID, [{ ord: 1, title: "Capítulo 1", startPage: 1, endPage: 32, origin: "manual" }]);
    evidence.addReadingItems(
      starts.map((page, index) => ({
        itemId: `${SOURCE_ID}-cap1-reconhecer-${index + 1}`,
        sourceId: SOURCE_ID,
        chapterOrd: 1,
        kind: "short" as const,
        category: "reconhecer" as const,
        prompt: `Pergunta ${index + 1}`,
        key: { kind: "short" as const, answer: `resposta-${index + 1}` },
        citations: [{ blockId: `p${page}-1`, quote: "Trecho do bloco." }],
        origin: "ai" as const,
      })),
    );
  } finally {
    evidence.close();
  }
  const learner = new SqliteLearnerStore(paths.learnerDb);
  try {
    const state: ExerciseState = {
      sessionId: "s-legacy",
      target,
      phase: "Input",
      sourceVisibility: "visible",
      hintLevel: "none",
      currentItem: { itemId: target.targetId, publicParameters: target.publicParameters, kind: "original" },
      attempts: [],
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
    learner.save(state);
  } finally {
    learner.close();
  }
  writeFileSync(
    join(paths.dir, ".web-state.json"),
    JSON.stringify({
      phase: "Input",
      sourceVisibility: "visible",
      sessionId: "s-legacy",
      targetId: target.targetId,
      updatedAt: "2026-12-29T12:00:00.000Z",
    }),
    "utf8",
  );
  const view = loadView(paths, "study.current", {
    now: new Date("2026-12-29T12:00:00.000Z"),
  }) as unknown as StudyView;
  return {
    view,
    cleanup(): void {
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

function allNodes(node: ShimElement): ShimElement[] {
  return [node, ...node.children.flatMap(allNodes)];
}

function imagesIn(root: ShimElement): ShimElement[] {
  return allNodes(root).filter((node) => node.tag.toLowerCase() === "img");
}

function pageNumbers(root: ShimElement): number[] {
  return imagesIn(root).map((image) => {
    const match = /\/page\/(\d+)\.png/u.exec(image.src);
    return match?.[1] === undefined ? Number.NaN : Number(match[1]);
  });
}

function buttonByText(root: ShimElement, label: string): ShimElement | undefined {
  return allNodes(root).find((node) => node.tag.toLowerCase() === "button" && node.textContent === label);
}

function reply(status: number, payload: unknown): ShimResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  };
}

function createRuntime(view: StudyView, materialMessages: unknown[] = []) {
  documentRef.body.replaceChildren();
  const main = documentRef.createElement("main");
  main.id = "main-column";
  const header = documentRef.createElement("header");
  const conversation = documentRef.createElement("section");
  conversation.id = "conversation";
  const contextColumn = documentRef.createElement("aside");
  contextColumn.id = "context-column";
  main.append(header, conversation);
  documentRef.body.append(main, contextColumn);

  const fetchStub: ShimFetch = async (input) => {
    const url = new URL(typeof input === "string" ? input : input.href, PAGE_HREF);
    if (url.pathname === "/api/view/study.current") return reply(200, view);
    return reply(404, { error: "not found" });
  };
  const runtime = {
    token: "reader-block-range-272",
    document: documentRef,
    window: dom.window,
    conversation,
    currentArea: "estudar",
    studyMaterialId: SOURCE_ID,
    state: { sourceVisibility: "visible" },
    materialStreams: new Map([[SOURCE_ID, { messages: materialMessages }]]),
    materialIndex: null,
    routed: null,
    sessionCrumbLabel: { textContent: "" },
    sessionCrumb: { hidden: true },
    backToConcursos: { hidden: true },
    materialHomeHost: { hidden: true, replaceChildren: () => undefined },
    materialSideHost: { hidden: true, replaceChildren: () => undefined },
    sourceUrl: (path: string) => `${path}?t=reader-block-range-272`,
    fetch: fetchStub,
    render: () => undefined,
    renderContext: () => undefined,
    renderSources: () => undefined,
    refreshStudy: async () => undefined,
    showConversation: () => undefined,
    send: async () => undefined,
    notifyLocally: () => undefined,
    showArea: () => undefined,
  };
  material.createMaterialController(runtime);
  return { runtime, main, conversation, contextColumn };
}

describe("S-272 — reader block range", () => {
  it("with a bound block the reader shows only that block's pages", async () => {
    const view = studyView();
    assert.deepEqual(estudar.sourcePages(view), [1, 2, 3, 4, 5, 6, 7, 8]);

    const container = documentRef.createElement("div");
    estudar.renderSourceColumn(view, container, documentRef);
    const pages = pageNumbers(container);
    assert.ok(pages.length > 0);
    assert.equal(
      pages.every((page) => page >= 1 && page <= 8),
      true,
    );
    assert.equal(pages.includes(9), false);
    assert.match(container.textContent, /Bloco 1 de 4/);
    assert.match(container.textContent, /Leia as páginas 1 a 8/);

    const { runtime, main } = createRuntime(view);
    await runtime.refreshStudy();
    const host = documentRef.getElementById("study-pages");
    assert.ok(host);
    const hostPages = pageNumbers(host);
    assert.ok(hostPages.length > 0);
    assert.equal(
      hostPages.every((page) => page >= 1 && page <= 8),
      true,
      "the material reader follows the block",
    );
    assert.equal(
      imagesIn(main).some((image) => /\/page\/(9|10)\.png/u.test(image.src)),
      false,
    );
  });

  it("with no bound block but a current block line, the reader shows that block and a Começar este bloco card", () => {
    const view = studyView({ block: null });
    assert.deepEqual(estudar.sourcePages(view), [1, 2, 3, 4, 5, 6, 7, 8]);

    const container = documentRef.createElement("div");
    const commands: string[] = [];
    estudar.renderSourceColumn(view, container, documentRef, {
      onCommand: (command) => commands.push(command),
    });
    const pages = pageNumbers(container);
    assert.ok(pages.length > 0);
    assert.equal(
      pages.every((page) => page >= 1 && page <= 8),
      true,
    );
    assert.equal(pages.includes(17), false);
    assert.match(container.textContent, /Bloco 1 de 4 · Leia as páginas 1 a 8/);
    const start = buttonByText(container, "Começar este bloco");
    assert.ok(start, "the unbound reading card offers Começar este bloco");
    start.dispatchEvent({ type: "click" });
    assert.deepEqual(commands, [`/study ${SOURCE_ID} --chapter 1`]);
    assert.equal(buttonByText(container, "Terminei de ler, pode perguntar"), undefined);
  });

  it("a legacy session with no stored plan and no block still shows only the current block", () => {
    const fixture = legacyRealView();
    try {
      const view = fixture.view;
      assert.equal(view.block, null);
      assert.equal(view.plan?.origin, "auto");
      assert.deepEqual(
        view.blocks.map((line) => ({ start: line.startPage, end: line.endPage, state: line.state })),
        [
          { start: 1, end: 8, state: "current" },
          { start: 9, end: 16, state: "next" },
          { start: 17, end: 24, state: "next" },
          { start: 25, end: 32, state: "next" },
        ],
      );
      assert.deepEqual(estudar.sourcePages(view), [1, 2, 3, 4, 5, 6, 7, 8]);

      const container = documentRef.createElement("div");
      estudar.renderSourceColumn(view, container, documentRef);
      const pages = pageNumbers(container);
      assert.deepEqual(pages, [1, 2, 3, 4, 5, 6, 7, 8]);
      assert.equal(pages.includes(9), false);
      assert.match(container.textContent, /Bloco 1 de 4 · Leia as páginas 1 a 8/);
    } finally {
      fixture.cleanup();
    }
  });

  it("the reader shows the full chapter only when there are no blocks", () => {
    const whole = studyView({ block: null, blocks: [], plan: null });
    assert.deepEqual(
      estudar.sourcePages(whole),
      Array.from({ length: 32 }, (_value, index) => index + 1),
    );
    const wholeContainer = documentRef.createElement("div");
    estudar.renderSourceColumn(whole, wholeContainer, documentRef);
    assert.equal(imagesIn(wholeContainer).length, 32);
    assert.match(wholeContainer.textContent, new RegExp(`${SOURCE_TITLE} · pp\\. 1–32`));
    assert.equal(wholeContainer.textContent.includes("Começar este bloco"), false);

    const doneLines = baseBlocks().map((line) => ({ ...line, state: "done" as const }));
    const noCurrent = studyView({ block: null, blocks: doneLines });
    assert.deepEqual(estudar.sourcePages(noCurrent), [], "a planned chapter never falls back to the whole range");

    const planOnly = studyView({ block: null, blocks: [], plan: { origin: "auto", reason: null } });
    assert.deepEqual(estudar.sourcePages(planOnly), [], "a plan alone never falls back to the whole range");
  });

  it("the block list is shown whenever blocks exist", () => {
    const unbound = studyView({ block: null });
    const list = documentRef.createElement("div");
    const section = context.renderChapterBlocks(unbound, list, documentRef);
    assert.ok(section, "the list renders with no bound block");
    assert.match(list.textContent, /Blocos deste capítulo/);
    const rows = allNodes(list).filter((node) => node.className.split(/\s+/u).includes("study-block-row"));
    assert.equal(rows.length, 5, "four blocks plus the closing step");
    assert.equal(rows[0]?.getAttribute("aria-current"), "step", "the current block stays marked");
    assert.ok(rows[0]?.className.split(/\s+/u).includes("current"));

    const plain = context.plainContextForArea("estudar", { studyCurrent: unbound });
    assert.ok(plain.lines.some((line) => /Blocos deste capítulo/.test(line)));
    assert.ok(plain.lines.some((line) => /Bloco|Páginas 1–8/.test(line)));
    assert.equal(context.contextColumnUseful("estudar", { studyCurrent: unbound }), true);

    const column = documentRef.createElement("div");
    context.renderContextColumn(column, "estudar", { studyCurrent: unbound }, documentRef);
    assert.match(column.textContent, /Blocos deste capítulo/);
    assert.match(column.textContent, /pp\. 1–8/);
  });

  it("a failed tutor kickoff leaves the reading card usable and shows the unavailable line", async () => {
    const failed = stream.applyPiRecord(estudar.initialState(), {
      type: "message_end",
      message: {
        role: "assistant",
        stopReason: "error",
        errorMessage: "429 Too Many Requests: insufficient balance",
        provider: "moonshot",
      },
    });
    const transcript = stream.learnerTranscript(failed);
    assert.equal(transcript.visible.length, 1, "the existing model notice appears once");
    assert.match(transcript.visible[0]?.text ?? "", /sem saldo/u);
    assert.equal((transcript.visible[0]?.text ?? "").includes("429"), false, "no raw provider error");

    const view = studyView();
    const container = documentRef.createElement("div");
    const commands: string[] = [];
    estudar.renderSourceColumn(view, container, documentRef, {
      onCommand: (command) => commands.push(command),
      tutorUnavailable: true,
    });
    const close = buttonByText(container, "Terminei de ler, pode perguntar");
    assert.ok(close, "the reading card stays usable");
    close.dispatchEvent({ type: "click" });
    assert.deepEqual(commands, ["/close"]);
    assert.match(container.textContent, /O tutor está indisponível agora; a pergunta deste bloco fica esperando\./);

    const { runtime } = createRuntime(view, [
      {
        role: "tutor",
        text: "",
        streaming: false,
        error: { message: "429 Too Many Requests: insufficient balance", hint: null },
      },
    ]);
    await runtime.refreshStudy();
    const host = documentRef.getElementById("study-pages");
    assert.ok(host);
    assert.ok(buttonByText(host, "Terminei de ler, pode perguntar"), "the reader card remains usable");
    assert.match(host.textContent, /O tutor está indisponível agora; a pergunta deste bloco fica esperando\./);

    runtime.materialStreams = new Map([
      [
        SOURCE_ID,
        {
          messages: [
            {
              role: "tutor",
              text: "Leia com atenção.",
              streaming: false,
              error: null,
            },
          ],
        },
      ],
    ]);
    await runtime.refreshStudy();
    assert.equal(
      host.textContent.includes("O tutor está indisponível agora"),
      false,
      "a later tutor turn clears the unavailable line",
    );
  });
});
