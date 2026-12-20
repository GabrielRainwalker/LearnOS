/**
 * S-245 — Estudar's reading block screen: the reading card with only its two
 * pages, the close command, the chapter's blocks in the side column, the
 * return-to-reading card after the questions and the plan origin. A non-reading
 * screen (no bound block) keeps yesterday's rendering untouched.
 */
import assert from "node:assert/strict";
import { before, beforeEach, describe, it } from "node:test";

import { createDom, type DomShim, installDom, type ShimDocument, type ShimElement } from "./dom-shim.ts";
import { assertDesignRules } from "./helpers/design-rules.ts";

const PAGE_HREF = "http://127.0.0.1:9/?t=reading-block-245";
const ESTUDAR_URL = new URL("../../web/public/areas/estudar.js", import.meta.url).href;
const CONTEXT_URL = new URL("../../web/public/shell/context.js", import.meta.url).href;

interface StudyBlockView {
  index: number;
  count: number;
  startPage: number;
  endPage: number;
  title: string | null;
  readOnly: boolean;
  closing: boolean;
}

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

interface StudyView {
  area: "study.current";
  target: { targetId: string; statement: string; category: string | null };
  source: { sourceId: string; title: string };
  chapter: { ord: number; title: string; startPage: number; endPage: number };
  phase: string;
  sourceVisible: boolean;
  item: { prompt: string; options?: string[] } | null;
  slots: { slot: string; filled: boolean }[];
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
    options?: { onCommand?: (command: string) => void; instruction?: string },
  ): void;
  renderPinnedItem(
    view: StudyView,
    container: ShimElement,
    documentRef: ShimDocument,
    onCommand: (command: string) => void,
  ): void;
  renderFim(
    view: StudyView | { visible: boolean },
    container: ShimElement,
    documentRef: ShimDocument,
    onCommand: (command: string) => void,
  ): void;
  renderBlockDone(
    view: StudyView,
    container: ShimElement,
    documentRef: ShimDocument,
    onCommand: (command: string) => void,
  ): boolean;
  resetReadingView(): void;
}

interface ContextModule {
  renderChapterBlocks(view: StudyView, container: ShimElement, documentRef: ShimDocument): ShimElement | null;
  renderContextColumn(
    container: ShimElement,
    area: string,
    state: Record<string, unknown>,
    doc: ShimDocument,
  ): ShimElement;
}

let dom: DomShim;
let documentRef: ShimDocument;
let estudar: EstudarModule;
let context: ContextModule;

before(async () => {
  dom = createDom({ href: PAGE_HREF, hash: "#/estudar/livro" });
  installDom(dom);
  documentRef = dom.document;
  estudar = (await import(ESTUDAR_URL)) as EstudarModule;
  context = (await import(CONTEXT_URL)) as ContextModule;
});

beforeEach(() => {
  estudar.resetReadingView();
});

function baseBlocks(): StudyBlockLine[] {
  return [
    {
      index: 0,
      startPage: 208,
      endPage: 213,
      title: "Projetos como redes",
      questions: 3,
      answered: 3,
      correct: 3,
      state: "done",
    },
    {
      index: 1,
      startPage: 214,
      endPage: 219,
      title: "Folga e caminho crítico",
      questions: 3,
      answered: 1,
      correct: 1,
      state: "current",
    },
    {
      index: 2,
      startPage: 220,
      endPage: 226,
      title: "Tempos incertos (PERT)",
      questions: 4,
      answered: 0,
      correct: 0,
      state: "next",
    },
    {
      index: 3,
      startPage: 227,
      endPage: 231,
      title: "Custo e encurtamento",
      questions: 2,
      answered: 0,
      correct: 0,
      state: "next",
    },
  ];
}

function baseBlock(overrides: Partial<StudyBlockView> = {}): StudyBlockView {
  return {
    index: 1,
    count: 4,
    startPage: 214,
    endPage: 219,
    title: "Folga e caminho crítico",
    readOnly: false,
    closing: false,
    ...overrides,
  };
}

function studyView(overrides: Partial<StudyView> = {}): StudyView {
  return {
    area: "study.current",
    target: {
      targetId: "livro-cap2-aplicar",
      statement: "Aplicar os conceitos do capítulo 2: Cloroplastos",
      category: "aplicar",
    },
    source: { sourceId: "livro", title: "Biologia Geral" },
    // S-244 narrows `chapter` to the bound block; the full range still comes
    // from the chapter's blocks.
    chapter: { ord: 2, title: "Cloroplastos", startPage: 214, endPage: 219 },
    phase: "Input",
    sourceVisible: true,
    item: null,
    slots: [],
    fim: null,
    block: baseBlock(),
    blocks: baseBlocks(),
    plan: { origin: "auto", reason: null },
    ...overrides,
  };
}

function allNodes(node: ShimElement): ShimElement[] {
  return [node, ...node.children.flatMap(allNodes)];
}

function imagesIn(root: ShimElement): ShimElement[] {
  return allNodes(root).filter((node) => node.tag.toLowerCase() === "img");
}

function buttonByText(root: ShimElement, label: string): ShimElement | undefined {
  return allNodes(root).find((node) => node.tag.toLowerCase() === "button" && node.textContent === label);
}

function pageNumbers(root: ShimElement): number[] {
  return imagesIn(root).map((image) => {
    const match = /\/page\/(\d+)\.png/.exec(image.src);
    return match?.[1] === undefined ? Number.NaN : Number(match[1]);
  });
}

describe("S-245 — Estudar reading block", () => {
  it("a bound block shows Bloco n de m and the pages to read", () => {
    const container = documentRef.createElement("div");
    estudar.renderSourceColumn(studyView(), container, documentRef, {
      instruction: "Leia até conseguir dizer o que é folga.",
    });
    const text = container.textContent;
    assert.match(text, /Bloco 2 de 4/);
    assert.match(text, /Leia as páginas 214 a 219/);
    assert.match(text, /Leia até conseguir dizer o que é folga\./);

    const single = studyView({
      chapter: { ord: 2, title: "Cloroplastos", startPage: 214, endPage: 214 },
      block: baseBlock({ startPage: 214, endPage: 214 }),
    });
    const singleContainer = documentRef.createElement("div");
    estudar.renderSourceColumn(single, singleContainer, documentRef);
    assert.match(singleContainer.textContent, /Leia a página 214/);

    const closing = studyView({
      block: baseBlock({ index: 4, count: 4, startPage: 208, endPage: 231, closing: true }),
    });
    const closingContainer = documentRef.createElement("div");
    estudar.renderSourceColumn(closing, closingContainer, documentRef);
    assert.match(closingContainer.textContent, /Fechamento do capítulo/);
  });

  it("only the block's pages are drawn, two at a time, and the chapter toggle widens the view", () => {
    const view = studyView();
    assert.deepEqual(estudar.sourcePages(view), [214, 215, 216, 217, 218, 219]);

    const container = documentRef.createElement("div");
    estudar.renderSourceColumn(view, container, documentRef);
    assert.deepEqual(pageNumbers(container), [214, 215], "two pages at a time, only the block's");
    assert.match(container.textContent, /Páginas 214–215 de 214–219/);

    buttonByText(container, "Próximas páginas")?.dispatchEvent({ type: "click" });
    assert.deepEqual(pageNumbers(container), [216, 217]);
    assert.match(container.textContent, /Páginas 216–217 de 214–219/);

    buttonByText(container, "Páginas anteriores")?.dispatchEvent({ type: "click" });
    assert.deepEqual(pageNumbers(container), [214, 215]);

    buttonByText(container, "Ver o capítulo inteiro")?.dispatchEvent({ type: "click" });
    assert.deepEqual(pageNumbers(container), [208, 209], "the toggle widens to the chapter range");
    assert.match(container.textContent, /Páginas 208–209 de 208–231/);
    assert.deepEqual(estudar.sourcePages(view), [214, 215, 216, 217, 218, 219], "sourcePages stays the block's range");

    // Closing the source resets the view toggle; the next open is the block again.
    estudar.renderSourceColumn({ ...view, sourceVisible: false }, container, documentRef);
    estudar.renderSourceColumn(view, container, documentRef);
    assert.deepEqual(pageNumbers(container), [214, 215]);
    assert.ok(buttonByText(container, "Ver o capítulo inteiro"));
  });

  it("Terminei de ler sends close", () => {
    const container = documentRef.createElement("div");
    const commands: string[] = [];
    estudar.renderSourceColumn(studyView(), container, documentRef, {
      onCommand: (command) => commands.push(command),
    });

    const close = buttonByText(container, "Terminei de ler, pode perguntar");
    assert.ok(close, "the reading card offers the close action");
    close.dispatchEvent({ type: "click" });
    assert.deepEqual(commands, ["/close"]);
    assert.match(container.textContent, /O livro fecha e vêm 2 perguntas sobre este bloco\./);

    const closed = documentRef.createElement("div");
    estudar.renderPinnedItem(
      studyView({
        phase: "ClosedAttempt",
        sourceVisible: false,
        item: { prompt: "Qual é a folga?", options: ["0", "1"] },
      }),
      closed,
      documentRef,
      () => {},
    );
    assert.match(closed.textContent, /Bloco 2 · pergunta 2 de 3 · livro fechado/);
  });

  it("the side column lists the chapter's blocks with done, current and next", () => {
    const view = studyView();
    const container = documentRef.createElement("div");
    context.renderChapterBlocks(view, container, documentRef);
    const text = container.textContent;
    assert.match(text, /Blocos deste capítulo/);
    assert.match(text, /Projetos como redes/);
    assert.match(text, /pp\. 208–213/);
    assert.match(text, /3 de 3 certas/);
    assert.match(text, /Folga e caminho crítico/);
    assert.match(text, /pp\. 214–219/);
    assert.match(text, /3 perguntas/);

    const rows = allNodes(container).filter((node) => node.className.split(/\s+/).includes("study-block-row"));
    assert.equal(rows.length, 5, "four chapter blocks plus the closing step");
    const marks = rows.map((row) =>
      allNodes(row)
        .find((node) => node.className.split(/\s+/).includes("study-block-mark"))
        ?.textContent.trim(),
    );
    assert.deepEqual(marks, ["✓", "→", "○", "○", "○"]);
    assert.ok(rows[1]?.className.split(/\s+/).includes("current"), "the current row is highlighted");
    assert.equal(rows[1]?.getAttribute("aria-current"), "step");
    assert.ok(!rows[2]?.className.split(/\s+/).includes("current"));
    assert.match(rows[4]?.textContent ?? "", /Fechamento do capítulo/);

    const column = documentRef.createElement("div");
    context.renderContextColumn(column, "estudar", { studyCurrent: view }, documentRef);
    assert.match(column.textContent, /Blocos deste capítulo/);
  });

  it("a finished block offers Continuar lendo, which sends study for the material", () => {
    const doneBlocks = baseBlocks().map((line) =>
      line.index === 1 ? { ...line, answered: 3, correct: 3, state: "done" as const } : line,
    );
    const doneView = studyView({
      phase: "ClosedAttempt",
      sourceVisible: false,
      item: { prompt: "Pergunta fechada", options: ["clorofila", "glicose"] },
      blocks: doneBlocks,
    });
    const container = documentRef.createElement("div");
    const commands: string[] = [];
    estudar.renderPinnedItem(doneView, container, documentRef, (command) => commands.push(command));
    assert.match(container.textContent, /Bloco 2 concluído · 3 de 3 certas/);
    assert.equal(buttonByText(container, "Terminei de ler, pode perguntar"), undefined);
    const continueButton = buttonByText(container, "Continuar lendo");
    assert.ok(continueButton, "the finished block offers Continuar lendo");
    continueButton.dispatchEvent({ type: "click" });
    assert.deepEqual(commands, ["/study livro"]);

    const closingView = studyView({
      phase: "Gate",
      sourceVisible: false,
      chapter: { ord: 10, title: "PERT/CPM", startPage: 208, endPage: 231 },
      block: baseBlock({ index: 4, count: 4, startPage: 208, endPage: 231, closing: true }),
      blocks: doneBlocks,
    });
    const closingContainer = documentRef.createElement("div");
    estudar.renderFim(closingView, closingContainer, documentRef, (command) => commands.push(command));
    assert.match(closingContainer.textContent, /Capítulo 10 concluído/);
    buttonByText(closingContainer, "Continuar lendo")?.dispatchEvent({ type: "click" });
    assert.deepEqual(commands, ["/study livro", "/study livro"]);
  });

  it("a read-only block offers Continuar lendo without questions", () => {
    const blocks = baseBlocks().map((line) =>
      line.index === 1 ? { ...line, questions: 0, answered: 0, correct: 0, state: "current" as const } : line,
    );
    const view = studyView({ block: baseBlock({ readOnly: true }), blocks });
    const container = documentRef.createElement("div");
    const commands: string[] = [];
    estudar.renderSourceColumn(view, container, documentRef, {
      onCommand: (command) => commands.push(command),
    });
    assert.match(container.textContent, /Este trecho ainda não tem perguntas\./);
    assert.equal(buttonByText(container, "Terminei de ler, pode perguntar"), undefined);
    const continueButton = buttonByText(container, "Continuar lendo");
    assert.ok(continueButton);
    continueButton.dispatchEvent({ type: "click" });
    assert.deepEqual(commands, ["/study livro"]);
  });

  it("the side column says whether the plan is automatic or the tutor's, with the reason", () => {
    const automatic = documentRef.createElement("div");
    context.renderChapterBlocks(studyView(), automatic, documentRef);
    assert.match(automatic.textContent, /Blocos do plano automático/);
    assert.equal(automatic.textContent.includes("Blocos definidos pelo tutor"), false);

    const tutorView = studyView({
      plan: { origin: "tutor", reason: "Você errou a folga duas vezes." },
    });
    const tutor = documentRef.createElement("div");
    context.renderChapterBlocks(tutorView, tutor, documentRef);
    assert.match(tutor.textContent, /Blocos definidos pelo tutor para você/);
    assert.match(tutor.textContent, /Você errou a folga duas vezes\./);
  });

  it("without a block the screen is unchanged", () => {
    const plainView = studyView({
      chapter: { ord: 2, title: "Cloroplastos", startPage: 11, endPage: 20 },
      sourceVisible: true,
      phase: "ClosedAttempt",
      item: { prompt: "Qual pigmento capta a luz?", options: ["clorofila", "glicose"] },
      block: null,
      blocks: [],
      plan: null,
    });
    assert.deepEqual(estudar.sourcePages(plainView), [11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);

    const container = documentRef.createElement("div");
    estudar.renderSourceColumn(plainView, container, documentRef);
    assert.equal(imagesIn(container).length, 10, "the whole chapter range is drawn as before");
    assert.match(container.textContent, /Biologia Geral · pp\. 11–20/);
    assert.equal(container.textContent.includes("Terminei de ler"), false);
    assert.equal(container.textContent.includes("Ver o capítulo inteiro"), false);
    assert.equal(container.textContent.includes("Próximas páginas"), false);

    const pinned = documentRef.createElement("div");
    estudar.renderPinnedItem(plainView, pinned, documentRef, () => {});
    assert.match(pinned.textContent, /Pergunta em aberto/);
    assert.match(pinned.textContent, /Qual pigmento capta a luz\?/);

    const side = documentRef.createElement("div");
    assert.equal(context.renderChapterBlocks(plainView, side, documentRef), null);
    assert.equal(side.children.length, 0, "no block means no blocks list");
  });

  it("Estudar with a block passes the design rules", () => {
    const root = documentRef.createElement("div");
    const main = documentRef.createElement("div");
    const aside = documentRef.createElement("aside");
    estudar.renderSourceColumn(studyView(), main, documentRef, {
      instruction: "Leia até conseguir dizer o que é folga.",
    });
    context.renderChapterBlocks(
      studyView({ plan: { origin: "tutor", reason: "Você errou a folga." } }),
      aside,
      documentRef,
    );
    root.append(main, aside);
    assert.doesNotThrow(() => assertDesignRules(root, { area: "Estudar · bloco de leitura" }));

    const doneRoot = documentRef.createElement("div");
    const doneBlocks = baseBlocks().map((line) =>
      line.index === 1 ? { ...line, answered: 3, correct: 3, state: "done" as const } : line,
    );
    estudar.renderBlockDone(studyView({ sourceVisible: false, blocks: doneBlocks }), doneRoot, documentRef, () => {});
    assert.doesNotThrow(() => assertDesignRules(doneRoot, { area: "Estudar · bloco concluído" }));
  });
});
