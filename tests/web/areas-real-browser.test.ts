/**
 * S-270 — the V3.8 browser pass fixes: the Concursos index layout, one card
 * menu in Biblioteca, discipline labels from source ids, Progresso's concurso
 * count and the Estudar chooser's main-chapter count.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { ensureProfile, profilePaths } from "../../src/state/profiles.ts";
import { loadView } from "../../web/views.ts";
import { createDom, type DomShim, installDom, type ShimElement } from "./dom-shim.ts";

const PAGE_HREF = "http://127.0.0.1:9/?t=s270-real-browser";

interface LibraryModule {
  renderLibrary(view: unknown, body: ShimElement, onCommand: (command: string) => void, options?: unknown): void;
}

interface ConcursosModule {
  renderConcursosView(
    view: unknown,
    body: ShimElement,
    actions: ShimElement,
    documentRef: DomShim["document"],
    handlers?: Record<string, unknown>,
  ): void;
}

interface ProgressoModule {
  renderProgress(view: unknown, body: ShimElement, onCommand?: (command: string) => void, deps?: unknown): void;
}

interface EstudarModule {
  renderContinue(
    view: unknown,
    container: ShimElement,
    document: DomShim["document"],
    handlers?: Record<string, unknown>,
  ): void;
}

interface FilterModule {
  disciplineFilter(
    doc: DomShim["document"],
    disciplines: string[],
    selected: string | null,
    onChange: (discipline: string | null) => void,
    options?: unknown,
  ): ShimElement;
  disciplineDisplayLabel(value: string | null | undefined, options?: unknown): string;
}

const LIBRARY_URL = new URL("../../web/public/areas/biblioteca.js", import.meta.url).href;
const CONCURSOS_URL = new URL("../../web/public/areas/concursos.js", import.meta.url).href;
const PROGRESSO_URL = new URL("../../web/public/areas/progresso.js", import.meta.url).href;
const ESTUDAR_URL = new URL("../../web/public/areas/estudar.js", import.meta.url).href;
const FILTER_URL = new URL("../../web/public/discipline-filter.js", import.meta.url).href;
const CONCURSOS_CSS = new URL("../../web/public/areas/concursos.css", import.meta.url);
const BIBLIOTECA_CSS = new URL("../../web/public/areas/biblioteca.css", import.meta.url);

let library: LibraryModule;
let concursos: ConcursosModule;
let progresso: ProgressoModule;
let estudar: EstudarModule;
let filter: FilterModule;
let initialDom: DomShim;

before(async () => {
  initialDom = createDom({ href: PAGE_HREF, hash: "#/concursos" });
  installDom(initialDom);
  library = (await import(LIBRARY_URL)) as LibraryModule;
  concursos = (await import(CONCURSOS_URL)) as ConcursosModule;
  progresso = (await import(PROGRESSO_URL)) as ProgressoModule;
  estudar = (await import(ESTUDAR_URL)) as EstudarModule;
  filter = (await import(FILTER_URL)) as FilterModule;
});

after(() => {
  installDom(initialDom);
});

function allNodes(root: ShimElement): ShimElement[] {
  return [root, ...root.children.flatMap(allNodes)];
}

function byClass(root: ShimElement, className: string): ShimElement[] {
  return allNodes(root).filter((node) => node.classList.contains(className));
}

function textOf(root: ShimElement): string {
  return [root.textContent, ...root.children.map(textOf)].join(" ");
}

function visibleText(root: ShimElement): string {
  if (root.hidden) return "";
  return [root.textContent, ...root.children.map(visibleText)].join(" ");
}

function buttonByText(root: ShimElement, label: string): ShimElement | undefined {
  return allNodes(root).find((node) => node.tag.toLowerCase() === "button" && node.textContent.trim() === label);
}

function cssBlock(css: string, selector: string): string {
  const start = css.indexOf(selector);
  assert.notEqual(start, -1, `missing ${selector}`);
  const open = css.indexOf("{", start);
  const close = css.indexOf("}", open);
  assert.ok(open !== -1 && close !== -1, `unterminated ${selector}`);
  return css.slice(open + 1, close);
}

function setup(hash: string): DomShim {
  const dom = createDom({ href: PAGE_HREF, hash });
  installDom(dom);
  return dom;
}

function newBody(dom: DomShim): ShimElement {
  return dom.document.createElement("div");
}

function chapter(ord: number, title: string, matter = false): Record<string, unknown> {
  return {
    ord,
    number: ord,
    title,
    startPage: ord * 10 + 1,
    endPage: (ord + 1) * 10,
    itemCount: 2,
    targetCount: 1,
    targetId: `livro-a-cap${ord}-reconhecer`,
    met: 0,
    matter,
  };
}

function materialSource(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    sourceId: "livro-a",
    title: "Estruturas de dados",
    author: "Ana Souza",
    kind: "book",
    pages: 60,
    chapterCount: 1,
    itemCount: 2,
    progress: { met: 0, total: 1 },
    lastStudiedAt: null,
    cover: { kind: "page", page: 1, url: "/api/source/livro-a/cover.png" },
    discipline: "Ciência de dados",
    chapters: [chapter(1, "1. Introdução")],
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

function indexView(selectedProfileId: string | null = null): Record<string, unknown> {
  return {
    area: "concursos.index",
    profiles: [],
    selectedProfileId,
    cards: [
      {
        profileId: "enade-2026",
        title: "ENADE 2026 — Engenharia de Computação",
        kindLine: "INEP/ENADE · 2026",
        objectsMet: 0,
        objectsTotal: 21,
      },
      {
        profileId: "enade-2025",
        title: "ENADE 2025 — Engenharia de Computação",
        kindLine: "INEP/ENADE · 2025",
        objectsMet: 0,
        objectsTotal: 2,
      },
    ],
    timeZone: "UTC",
    actions: [],
  };
}

function renderConcursos(view: Record<string, unknown>, hash = "#/concursos") {
  const dom = setup(hash);
  const body = newBody(dom);
  const actions = newBody(dom);
  const opened: [string, string | undefined][] = [];
  concursos.renderConcursosView(view, body, actions, dom.document, {
    open: (next: string, id?: string) => opened.push([next, id]),
    onCommand: () => {},
  });
  return { dom, body, actions, opened };
}

describe("S-270 — areas seen in a real browser", () => {
  it("the Concursos index has no body heading and lays out cards in a grid with a same-height Novo concurso card", () => {
    const { body } = renderConcursos(indexView("enade-2026"));
    assert.equal(
      allNodes(body).some((node) => node.tag.toLowerCase() === "h2" && node.textContent.trim() === "Concursos"),
      false,
      "the body never repeats the page header",
    );

    const grid = byClass(body, "concurso-index-grid")[0];
    assert.ok(grid, "the cards sit in one grid");
    const cards = byClass(grid, "concurso-card-profile");
    assert.equal(cards.length, 2);
    const newCard = byClass(grid, "concurso-new-card")[0];
    assert.ok(newCard, "the Novo concurso card is part of the same grid");
    assert.match(textOf(newCard), /Cadastrar outro concurso/);
    assert.ok(buttonByText(newCard, "Novo concurso"), "the new card carries its button");

    const css = readFileSync(CONCURSOS_CSS, "utf8");
    assert.match(
      cssBlock(css, ".concurso-index-grid"),
      /grid-template-columns:\s*repeat\(auto-fill,\s*minmax\(280px,\s*1fr\)\)/,
    );
    const title = cssBlock(css, ".concurso-card-title");
    assert.match(title, /font-family:\s*var\(--font-serif\)/);
    assert.match(title, /font-size:\s*var\(--text-xl\)/, "the card title is about 20px");
    assert.match(title, /-webkit-line-clamp:\s*3/, "the card title wraps up to three lines");
    assert.match(cssBlock(css, ".concurso-new-card"), /border:\s*1px dashed var\(--rule\)/, "the new card is dashed");
    assert.match(cssBlock(css, ".concurso-card"), /height:\s*100%/, "cards share the grid row height");
  });

  it("the Continuar line is one action row", () => {
    const { body, opened } = renderConcursos(indexView("enade-2026"));
    const strip = byClass(body, "concurso-continue")[0];
    assert.ok(strip, "the Continuar line renders");
    assert.ok(strip.classList.contains("action-row"), "the line is one actionRow");
    assert.equal(
      byClass(body, "action-row__title").some((node) => node.textContent.includes("Continuar: ENADE 2026")),
      true,
    );
    const actions = byClass(strip, "action-row__actions")[0];
    assert.ok(actions, "Abrir sits in the row actions");
    const open = byClass(strip, "concurso-continue-open")[0];
    assert.ok(open && actions.contains(open), "Abrir is on the right of the same row");
    open.dispatchEvent({ type: "click" });
    assert.deepEqual(opened.at(-1), ["concursos.visao", "enade-2026"]);

    const grid = byClass(body, "concurso-index-grid")[0];
    assert.ok(grid);
    assert.equal(strip.parentElement, grid.parentElement, "the row has the same width as the grid");
    const css = readFileSync(CONCURSOS_CSS, "utf8");
    assert.doesNotMatch(
      cssBlock(css, ".concurso-continue"),
      /max-width:\s*46rem/,
      "the row no longer stops before the grid",
    );
  });

  it("a Biblioteca card has exactly one overflow menu, with the cover choices in it", () => {
    const dom = setup("#/biblioteca");
    const body = newBody(dom);
    const commands: string[] = [];
    library.renderLibrary(materialsView(), body, (command) => commands.push(command));

    const card = byClass(body, "library-card")[0];
    assert.ok(card, "the shelf draws a card");
    assert.equal(byClass(card, "overflow-menu").length, 1, "one overflow menu per card");
    assert.equal(byClass(card, "overflow-menu__trigger").length, 1, "one ellipsis trigger per card");
    const trigger = byClass(card, "overflow-menu__trigger")[0];
    assert.ok(trigger);
    trigger.dispatchEvent({ type: "click" });
    const menu = byClass(card, "overflow-menu__menu")[0];
    assert.ok(menu && menu.hidden === false, "the menu opens");

    const labels = allNodes(menu)
      .filter((node) => node.classList.contains("overflow-menu__item"))
      .map((node) => node.textContent.trim());
    assert.ok(labels.includes("Capa: página 1 do PDF"));
    assert.ok(labels.includes("Escolher outra capa…"));
    const separator = byClass(menu, "library-menu-separator")[0];
    assert.ok(separator, "the cover choices sit under a separator");
    assert.equal(separator.getAttribute("role"), "separator");
    const children = menu.children;
    const separatorIndex = children.indexOf(separator);
    const coverIndex = children.findIndex((node) => node.textContent.trim() === "Capa: página 1 do PDF");
    assert.ok(separatorIndex > 0 && separatorIndex < coverIndex, "the separator precedes the cover choices");

    const pageOne = buttonByText(menu, "Capa: página 1 do PDF");
    assert.ok(pageOne);
    pageOne.dispatchEvent({ type: "click" });
    assert.deepEqual(commands, ["/library cover livro-a page 1"]);

    const css = readFileSync(BIBLIOTECA_CSS, "utf8");
    assert.match(cssBlock(css, ".library-menu-separator"), /background:\s*var\(--rule\)/);
  });

  it("a discipline equal to a source id is labelled with the material title or Sem disciplina", () => {
    const dom = setup("#/biblioteca");
    const body = newBody(dom);
    const view = materialsView({
      disciplines: ["livro-a", "livro-b", "livro-c", "livro-d", "Química"],
      sources: [
        materialSource({ sourceId: "livro-a", title: "Estruturas de dados", discipline: "livro-a" }),
        materialSource({ sourceId: "livro-b", title: "Mecânica", discipline: "livro-b" }),
        materialSource({ sourceId: "livro-c", title: "fonte", discipline: "livro-c" }),
        materialSource({ sourceId: "livro-d", title: "livro-d", discipline: "livro-d" }),
        materialSource({ sourceId: "livro-e", title: "Química Geral", discipline: "Química" }),
      ],
    });
    library.renderLibrary(view, body, () => {});

    const chips = byClass(body, "choice-chip").map((node) => node.textContent.trim());
    assert.ok(chips.includes("Estruturas de dados"), "the source title replaces the source id");
    assert.ok(chips.includes("Mecânica"));
    assert.ok(chips.includes("Química"));
    assert.equal(chips.filter((label) => label === "Sem disciplina").length, 1, "unlabelled source ids share one chip");
    for (const raw of ["livro-a", "livro-b", "livro-c", "livro-d"]) {
      assert.equal(chips.includes(raw), false, `raw source id '${raw}' never labels a chip`);
    }

    const noDiscipline = allNodes(body).find(
      (node) => node.classList.contains("choice-chip") && node.textContent.trim() === "Sem disciplina",
    );
    assert.ok(noDiscipline);
    noDiscipline.dispatchEvent({ type: "click" });
    const shelf = byClass(body, "library-shelf")[0];
    assert.ok(shelf);
    const visible = visibleText(shelf);
    assert.match(visible, /fonte/);
    assert.match(visible, /livro-d/);
    assert.equal(
      visible.includes("Estruturas de dados") || visible.includes("Mecânica"),
      false,
      "the chip groups both unlabelled materials",
    );

    const picker = filter.disciplineFilter(
      dom.document,
      ["an-introduction-to-mechanics", "Cristalografia"],
      null,
      () => {},
    );
    const pickerChips = byClass(picker, "choice-chip").map((node) => node.textContent.trim());
    assert.ok(pickerChips.includes("Sem disciplina"), "a source id without a title becomes Sem disciplina");
    assert.ok(pickerChips.includes("Cristalografia"));
    assert.equal(pickerChips.includes("an-introduction-to-mechanics"), false);
    assert.equal(filter.disciplineDisplayLabel("livro-a", { sources: view.sources }), "Estruturas de dados");
  });

  it("the discipline filter is hidden when there is at most one choice besides Todas", () => {
    const dom = setup("#/biblioteca");
    const none = filter.disciplineFilter(dom.document, [], null, () => {});
    assert.equal(none.hidden, true, "zero choices hides the filter");
    assert.equal(none.style.display, "none");

    const one = filter.disciplineFilter(dom.document, ["Física"], null, () => {});
    assert.equal(one.hidden, true, "one choice besides Todas still hides the filter");
    assert.equal(one.style.display, "none");

    const two = filter.disciplineFilter(dom.document, ["Física", "Química"], null, () => {});
    assert.equal(two.hidden, false, "two choices show the filter");
    assert.notEqual(two.style.display, "none");
    assert.equal(byClass(two, "choice-chip").length, 3, "Todas plus the two choices");
  });

  it("Progresso counts concurso objects like the Concursos index", () => {
    const dom = setup("#/progresso");
    const body = newBody(dom);
    const view = {
      area: "progress",
      estudo: [],
      concursos: [
        {
          profileId: "enade-2026",
          name: "ENADE 2026",
          simulations: [],
          objects: [
            { label: "Algoritmos", met: 1, total: 1 },
            { label: "Redes", met: 0, total: 0 },
            { label: "Banco de dados", met: 1, total: 2 },
            { label: "Compiladores", met: 0, total: 2 },
          ],
        },
      ],
      patterns: [],
      provas: { skills: [], banks: [], examCount: 0, text: "" },
      coverage: { courses: [], lines: [] },
      portfolio: { counts: [], closed: [] },
      rubrics: [],
      usage: { timeZone: "UTC", session: {}, day: {}, month: {} },
      actions: [],
    };
    progresso.renderProgress(view, body, () => {});

    const line = byClass(body, "progress-concurso-link")[0];
    assert.ok(line, "the concurso line renders");
    assert.match(textOf(line), /1 de 4 objetos/, "one fully met object out of four, never the sum of targets");
    assert.doesNotMatch(textOf(line), /2 de 5 objetos/);

    const button = buttonByText(body, "Ver o progresso");
    assert.ok(button, "Visão geral keeps Ver o progresso");
    assert.ok(button.classList.contains("btn--secondary"), "it is a secondary button");
    assert.equal(button.classList.contains("btn--primary"), false);
    assert.equal(button.style.alignSelf, "flex-start", "it is sized to its text, not stretched to the column");
  });

  it("the Estudar chooser counts main chapters only, matching Biblioteca", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s270-"));
    try {
      const paths = profilePaths(dataDir, "default");
      ensureProfile(paths);
      const evidence = new SqliteEvidenceStore(paths.evidenceDb);
      try {
        evidence.addSource({
          sourceId: "mechanics",
          hash: "sha256:mechanics",
          role: "primary",
          authority: 1,
          lineage: "independent",
          title: "An Introduction to Mechanics",
          pages: 500,
        });
        const chapters = [
          { ord: 1, title: "CONTENTS", startPage: 1, endPage: 4, origin: "manual" as const },
          ...Array.from({ length: 14 }, (_, index) => ({
            ord: index + 2,
            title: `Capítulo ${index + 1}`,
            startPage: 5 + index * 20,
            endPage: 4 + (index + 1) * 20,
            origin: "manual" as const,
          })),
          ...["PREFACE", "APPENDIX", "REFERENCES", "ANSWERS", "ALPHABET", "PREFIXES", "HINTS", "INDEX"].map(
            (title, index) => ({
              ord: 16 + index,
              title,
              startPage: 285 + index * 4,
              endPage: 288 + index * 4,
              origin: "manual" as const,
            }),
          ),
        ];
        evidence.setChapters("mechanics", chapters);
      } finally {
        evidence.close();
      }

      const catalog = { targets: [], courses: [] };
      const estudarView = loadView(paths, "estudar.capitulos", { now: new Date(), catalog }) as {
        sources: { mainChapterCount?: number; chapters: unknown[] }[];
      };
      const source = estudarView.sources[0];
      assert.ok(source);
      assert.equal(source.chapters.length, 23, "the view still knows all outline entries");
      assert.equal(source.mainChapterCount, 14, "the view exposes the main-chapter count");

      const bibliotecaView = loadView(paths, "materials", { catalog }) as {
        sources: { chapterCount: number }[];
      };
      assert.equal(bibliotecaView.sources[0]?.chapterCount, 14, "Biblioteca counts fourteen chapters");

      const dom = setup("#/estudar");
      const body = newBody(dom);
      estudar.renderContinue(estudarView, body, dom.document, {});
      const rows = byClass(body, "estudar-choose-row");
      assert.equal(rows.length, 1);
      const text = textOf(rows[0] as ShimElement).replace(/\s+/gu, " ");
      assert.match(text, /Livro · 14 capítulos/, "Estudar says the same fourteen chapters");
      assert.equal(text.includes("23 capítulos"), false, "front and back matter are not counted");
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
