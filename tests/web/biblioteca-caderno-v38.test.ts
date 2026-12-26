/**
 * S-263 — Biblioteca and Caderno V3.8 polish.
 *
 * The shelf card keeps the cover alone and moves its menus to the title line,
 * lets the title wrap to three lines, uses the learner's words for meta,
 * progress and last study, and turns the top into a real drop zone. The
 * Caderno drops "alvo", shows a proper closed notice with one text-sized
 * button, and replaces both native selects with the shared listbox.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { createDom, installDom, type ShimDocument, type ShimElement } from "./dom-shim.ts";

interface LibraryModule {
  renderLibrary(view: unknown, body: ShimElement, onCommand: (command: string) => void, options?: unknown): void;
}

interface CadernoModule {
  renderCaderno(
    view: unknown,
    body: ShimElement,
    onCommand: (command: string) => void,
    doc?: ShimDocument,
    options?: Record<string, unknown>,
  ): ShimElement;
  renderCadernoClosed(body: ShimElement, doc?: ShimDocument, destination?: string): ShimElement;
}

interface ContextModule {
  contextForArea(area: string, state?: Record<string, unknown>): { title: string; lines: string[] };
}

const LIBRARY_URL = new URL("../../web/public/areas/biblioteca.js", import.meta.url).href;
const CADERNO_URL = new URL("../../web/public/areas/caderno.js", import.meta.url).href;
const CONTEXT_URL = new URL("../../web/public/shell/context.js", import.meta.url).href;
const BIBLIOTECA_CSS = new URL("../../web/public/areas/biblioteca.css", import.meta.url);
const CADERNO_CSS = new URL("../../web/public/areas/caderno.css", import.meta.url);
const PAGE_HREF = "http://127.0.0.1:9/?t=s263-v38";

let library: LibraryModule;
let caderno: CadernoModule;

function setup(hash = "#/biblioteca"): ReturnType<typeof createDom> {
  const dom = createDom({ href: PAGE_HREF, hash });
  installDom(dom);
  return dom;
}

function allNodes(root: ShimElement): ShimElement[] {
  return [root, ...root.children.flatMap(allNodes)];
}

function byClass(root: ShimElement, className: string): ShimElement[] {
  return allNodes(root).filter((node) => node.classList.contains(className));
}

function byText(root: ShimElement, tag: string, text: string): ShimElement | undefined {
  return allNodes(root).find((node) => node.tag.toLowerCase() === tag && node.textContent.trim() === text);
}

function chapter(ord: number, title: string) {
  return {
    ord,
    number: ord,
    title,
    startPage: ord * 20 + 1,
    endPage: (ord + 1) * 20,
    itemCount: 4,
    targetCount: 2,
    targetId: `livro-a-cap${ord}-reconhecer`,
    met: 1,
    matter: false,
  };
}

function materialSource(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    sourceId: "livro-a",
    title: "Estruturas de dados",
    kind: "book",
    pages: 60,
    chapterCount: 2,
    itemCount: 12,
    progress: { met: 1, total: 2 },
    lastStudiedAt: "2026-12-09T12:00:00.000Z",
    cover: { kind: "page", page: 1, url: "/api/source/livro-a/cover.png" },
    discipline: "Ciência de dados",
    chapters: [chapter(1, "1. Introdução"), chapter(2, "2. Árvores")],
    reviewItems: [],
    figureList: [],
    actions: [],
    ...overrides,
  };
}

function materialsView(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    area: "materials",
    closed: false,
    disciplines: ["Ciência de dados", "Física"],
    sources: [
      materialSource(),
      materialSource({
        sourceId: "livro-b",
        title: "Mecânica",
        discipline: "Física",
        chapterCount: 1,
        itemCount: 4,
        progress: { met: 0, total: 1 },
        lastStudiedAt: null,
        cover: { kind: "page", page: 1, url: "/api/source/livro-b/cover.png" },
        chapters: [chapter(1, "1. Movimento")],
      }),
    ],
    gaps: [],
    videoCount: 0,
    syntheses: [],
    actions: [],
    ...overrides,
  };
}

function cadernoView(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    area: "caderno",
    notes: [
      {
        at: "2026-03-04T09:05",
        text: "Lei de Bragg: os planos difratam o feixe.",
        targetId: "bragg",
        phase: null,
        file: "/tmp/notas/2026-03-04.md",
        target: {
          targetId: "bragg",
          statement: "Demonstre a Lei de Bragg.",
          discipline: "Física",
          sourceId: "manual",
          sourceTitle: "Cristalografia",
          chapterOrd: 2,
          chapterTitle: "Difração",
        },
      },
    ],
    query: "",
    targetId: null,
    total: 1,
    folder: "/tmp/notas",
    exportPath: "/api/notebook/export",
    targets: [{ targetId: "bragg", statement: "Demonstre a Lei de Bragg.", discipline: "Física" }],
    actions: [],
    ...overrides,
  };
}

function cssBlock(css: string, selector: string): string {
  const start = css.indexOf(selector);
  assert.notEqual(start, -1, `missing ${selector}`);
  const open = css.indexOf("{", start);
  const close = css.indexOf("}", open);
  assert.ok(open !== -1 && close !== -1, `unterminated ${selector}`);
  return css.slice(open + 1, close);
}

describe("S-263 — Biblioteca and Caderno V3.8", () => {
  it("the card has one menu on the title line, outside the cover, with the cover choices in it", async () => {
    const dom = setup();
    library = (await import(LIBRARY_URL)) as LibraryModule;
    const body = dom.document.createElement("div");
    library.renderLibrary(materialsView(), body, () => {});

    const card = byClass(body, "library-card")[0];
    assert.ok(card !== undefined, "the shelf draws a card");
    const cover = byClass(card, "library-cover")[0];
    assert.ok(cover !== undefined, "the card has its cover box");

    const menus = allNodes(card).filter((node) => node.classList.contains("overflow-menu"));
    assert.equal(menus.length, 1, "the card has exactly one overflow menu");
    const menu = menus[0];
    assert.ok(menu !== undefined);
    assert.equal(cover.contains(menu), false, "the menu is not inside the cover");
    assert.equal(
      allNodes(cover).some((node) => node.tag.toLowerCase() === "button"),
      false,
      "the cover stands alone with no button over the image",
    );
    assert.ok(menu.closest(".library-card-head") !== null, "the menu sits on the title line");
    assert.equal(byClass(card, "overflow-menu__trigger").length, 1, "one ellipsis trigger per card");

    const trigger = byClass(card, "overflow-menu__trigger")[0];
    assert.ok(trigger !== undefined);
    trigger.dispatchEvent({ type: "click" });
    const labels = byClass(menu, "overflow-menu__item").map((node) => node.textContent);
    assert.ok(labels.includes("Capa: página 1 do PDF"), "the cover choices live in the same menu");
    assert.ok(labels.includes("Escolher outra capa…"));
    assert.ok(byClass(menu, "library-menu-separator").length === 1, "the cover choices sit under a separator");
  });

  it("the card title is not truncated with an ellipsis and carries the full title", async () => {
    const dom = setup();
    library = (await import(LIBRARY_URL)) as LibraryModule;
    const longTitle = "An Introduction to Mechanics and the Deep Structures of Matter";
    const body = dom.document.createElement("div");
    library.renderLibrary(materialsView({ sources: [materialSource({ title: longTitle })] }), body, () => {});

    const title = byClass(body, "library-card-title")[0];
    assert.ok(title !== undefined, "the card draws its title");
    assert.equal(title.textContent, longTitle, "the title text is complete");
    assert.equal(title.getAttribute("title"), longTitle, "the full title is in the title attribute");

    const css = readFileSync(BIBLIOTECA_CSS, "utf8");
    const rule = cssBlock(css, ".library-card-title");
    assert.match(rule, /-webkit-line-clamp:\s*3/u, "the title wraps up to three lines");
    assert.match(rule, /display:\s*-webkit-box/u);
    assert.doesNotMatch(rule, /text-overflow:\s*ellipsis/u, "the title is not truncated with an ellipsis");
    assert.doesNotMatch(rule, /white-space:\s*nowrap/u);
    assert.match(rule, /font-family:\s*var\(--font-serif\)/u, "the title uses Newsreader");
  });

  it("the card meta and last-studied lines use the new words", async () => {
    const dom = setup();
    library = (await import(LIBRARY_URL)) as LibraryModule;
    const body = dom.document.createElement("div");
    library.renderLibrary(
      materialsView({
        sources: [
          materialSource({
            chapterCount: 14,
            itemCount: 10,
            progress: { met: 0, total: 3 },
            lastStudiedAt: "2026-12-09T12:00:00.000Z",
          }),
          materialSource({
            sourceId: "livro-b",
            title: "Mecânica",
            lastStudiedAt: null,
            cover: { kind: "page", page: 1, url: "/api/source/livro-b/cover.png" },
          }),
        ],
      }),
      body,
      () => {},
    );

    const cards = byClass(body, "library-card");
    assert.equal(cards.length, 2);
    const first = cards[0];
    const second = cards[1];
    assert.ok(first !== undefined && second !== undefined);
    assert.equal(byClass(first, "library-card-meta")[0]?.textContent, "Livro · 14 capítulos · 10 itens");
    assert.match(first.textContent, /0 de 3 objetivos/u, "the progress detail reads 0 de 3 objetivos");
    assert.equal(byClass(first, "library-card-last")[0]?.textContent, "Estudado em 09/12");
    assert.equal(byClass(second, "library-card-last")[0]?.textContent, "Ainda não estudado");
  });

  it("the drop zone has a title, one sentence and Escolher arquivo", async () => {
    const dom = setup();
    library = (await import(LIBRARY_URL)) as LibraryModule;
    const body = dom.document.createElement("div");
    library.renderLibrary(materialsView(), body, () => {});

    const zone = byClass(body, "library-drop")[0];
    assert.ok(zone !== undefined, "the Biblioteca has a drop zone");
    assert.match(zone.textContent, /Adicionar material/u, "the zone has its title");
    assert.equal(
      byText(zone, "p", "Solte aqui um PDF ou fotos de páginas, ou escolha um arquivo.") !== undefined,
      true,
    );
    assert.match(zone.textContent, /os arquivos ficam na pasta de dados; nada entra no repositório/u);
    assert.ok(byText(zone, "button", "Escolher arquivo") !== undefined, "the zone offers Escolher arquivo");
    assert.equal(byText(zone, "button", "Abrir arquivo"), undefined, "the old picker label is gone");
    assert.match(body.textContent, /Adicionar material/u);

    zone.dispatchEvent({ type: "dragover", preventDefault: () => undefined });
    assert.equal(zone.classList.contains("library-drop-active"), true, "dragging over highlights the zone");
    zone.dispatchEvent({ type: "dragleave" });
    assert.equal(zone.classList.contains("library-drop-active"), false);

    const css = readFileSync(BIBLIOTECA_CSS, "utf8");
    assert.match(cssBlock(css, ".library-drop"), /border:\s*1px dashed/u, "the zone is a dashed hairline");
    assert.match(css, /\.library-drop-active\s*\{/u, "dragging has a highlight style");
  });

  it("the discipline filter in Biblioteca is a chip group", async () => {
    const dom = setup();
    library = (await import(LIBRARY_URL)) as LibraryModule;
    const body = dom.document.createElement("div");
    library.renderLibrary(materialsView(), body, () => {});

    assert.equal(
      allNodes(body).some((node) => node.tag.toLowerCase() === "select"),
      false,
      "no native select is used",
    );
    const filter = byClass(body, "discipline-filter")[0];
    assert.ok(filter !== undefined, "the shared discipline filter is painted");
    assert.ok(byClass(filter, "choice-chips").length === 1, "the filter is a chip group");
    const group = allNodes(filter).find((node) => node.getAttribute("role") === "radiogroup");
    assert.ok(group !== undefined && group.getAttribute("aria-label") === "Disciplina");
    const chips = allNodes(filter).filter((node) => node.getAttribute("role") === "radio");
    assert.equal(chips.length, 3, "Todas plus the two disciplines");

    const physics = chips.find((chip) => chip.textContent.trim() === "Física");
    assert.ok(physics !== undefined);
    physics.dispatchEvent({ type: "click" });
    assert.match(body.textContent, /Mecânica/u);
    assert.ok(!body.textContent.includes("Estruturas de dados"), "the chip narrows the shelf");
  });

  it("Caderno never says alvo in visible text", async () => {
    const dom = setup("#/caderno");
    caderno = (await import(CADERNO_URL)) as CadernoModule;
    const body = dom.document.createElement("div");
    caderno.renderCaderno(cadernoView(), body, () => {}, dom.document);

    assert.doesNotMatch(body.textContent, /\balvo\b/iu, "the Caderno area has no internal term");
    const closed = dom.document.createElement("div");
    caderno.renderCadernoClosed(closed, dom.document, "estudar");
    assert.doesNotMatch(closed.textContent, /\balvo\b/iu, "the closed Caderno has no internal term either");

    const context = (await import(CONTEXT_URL)) as ContextModule;
    const lines = context.contextForArea("caderno").lines.join(" ");
    assert.match(lines, /ligadas ao assunto ou capítulo/u);
    assert.doesNotMatch(lines, /\balvo\b/iu, "the context copy drops the internal term");
  });

  it("the closed Caderno shows a notice with one text-sized button", async () => {
    const dom = setup("#/caderno");
    caderno = (await import(CADERNO_URL)) as CadernoModule;
    const body = dom.document.createElement("div");
    caderno.renderCadernoClosed(body, dom.document, "estudar");

    const notice = byClass(body, "caderno-closed")[0];
    assert.ok(notice !== undefined, "the closed state is a notice");
    assert.ok(notice.classList.contains("notice"), "it uses the shared notice component");
    assert.equal(byClass(notice, "notice__title")[0]?.textContent, "O caderno está fechado durante a tentativa");
    assert.equal(byClass(notice, "notice__text")[0]?.textContent, "Ele volta quando você responder ou encerrar.");
    assert.ok(!notice.textContent.includes("o caderno fecha junto com a fonte"));

    const actions = allNodes(notice).filter(
      (node) => node.tag.toLowerCase() === "a" || node.tag.toLowerCase() === "button",
    );
    assert.equal(actions.length, 1, "the notice has exactly one action");
    const action = actions[0];
    assert.ok(action !== undefined);
    assert.equal(action.textContent, "Ir para a tentativa");
    assert.equal(action.href, "#/estudar");
    assert.equal(action.getAttribute("data-destination"), "estudar");

    const css = readFileSync(CADERNO_CSS, "utf8");
    const rule = cssBlock(css, ".caderno-closed-action");
    assert.match(rule, /align-self:\s*flex-start/u);
    assert.match(rule, /width:\s*auto/u);
    assert.doesNotMatch(rule, /width:\s*100%/u, "the button is sized to its text");
  });

  it("Caderno uses listboxes instead of native selects", async () => {
    const dom = setup("#/caderno");
    caderno = (await import(CADERNO_URL)) as CadernoModule;
    const body = dom.document.createElement("div");
    caderno.renderCaderno(cadernoView(), body, () => {}, dom.document);

    assert.equal(
      allNodes(body).some((node) => node.tag.toLowerCase() === "select"),
      false,
      "no native select remains in the Caderno",
    );
    const listboxes = byClass(body, "listbox");
    assert.equal(listboxes.length, 2, "the subject filter and the link control are listboxes");
    const filter = listboxes.find((node) => node.textContent.includes("Filtrar por assunto"));
    const link = listboxes.find((node) => node.textContent.includes("Ligar a um assunto"));
    assert.ok(filter !== undefined, "the filter keeps its label");
    assert.ok(link !== undefined, "the link control keeps its label");
    assert.equal(allNodes(body).filter((node) => node.getAttribute("role") === "listbox").length, 2);
  });
});
