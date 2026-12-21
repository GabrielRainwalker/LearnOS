/**
 * S-209 — the Biblioteca is a bookshelf.
 *
 * The shelf opens one card per imported source; the card opens
 * `#/biblioteca/<sourceId>`, whose tabs fold front and back matter away and
 * obey the S-113 closure. The view is read-only: it names the material, dates
 * the last attempt and leaves every write to the existing commands.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { ensureProfile, type ProfilePaths, profilePaths } from "../../src/state/profiles.ts";
import {
  learnerGapLines,
  type MaterialChapterLine,
  type MaterialSourceLine,
  type MaterialsView,
  materialChapterLines,
  materialChapterTitle,
} from "../../web/views/biblioteca.ts";
import { loadView } from "../../web/views.ts";
import { createDom, installDom, type ShimElement } from "./dom-shim.ts";

const LIBRARY_URL = new URL("../../web/public/areas/biblioteca.js", import.meta.url).href;
const PAGE_HREF = "http://127.0.0.1:9/?t=s209-bookshelf";

interface LibraryModule {
  renderLibrary(view: unknown, body: ShimElement, onCommand: (command: string) => void, options?: unknown): void;
}

let cached: Promise<LibraryModule> | null = null;

function loadLibrary(): Promise<LibraryModule> {
  cached = cached ?? (import(LIBRARY_URL) as Promise<LibraryModule>);
  return cached;
}

function setup(hash: string): ReturnType<typeof createDom> {
  const dom = createDom({ href: PAGE_HREF, hash });
  installDom(dom);
  return dom;
}

function allNodes(node: ShimElement): ShimElement[] {
  return [node, ...node.children.flatMap(allNodes)];
}

function nodesWithClass(root: ShimElement, className: string): ShimElement[] {
  return allNodes(root).filter((node) => node.classList.contains(className));
}

function chapter(ord: number, title: string, matter = false): MaterialChapterLine {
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
    matter,
  };
}

function materialSource(overrides: Partial<MaterialSourceLine> = {}): MaterialSourceLine {
  return {
    sourceId: "livro-a",
    title: "Estruturas de dados",
    kind: "book",
    pages: 60,
    chapterCount: 2,
    itemCount: 12,
    progress: { met: 1, total: 2 },
    lastStudiedAt: "2026-12-12T12:00:00.000Z",
    cover: { kind: "page", page: 1, url: "/api/source/livro-a/cover.png" },
    discipline: "Ciência de dados",
    chapters: [chapter(1, "1. Introdução"), chapter(2, "2. Árvores")],
    reviewItems: [],
    figureList: [],
    actions: [],
    ...overrides,
  };
}

function materialsView(overrides: Partial<MaterialsView> = {}): MaterialsView {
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
        pages: 120,
        lastStudiedAt: "2026-12-10T12:00:00.000Z",
        cover: { kind: "page", page: 1, url: "/api/source/livro-b/cover.png" },
        chapters: [chapter(1, "1. Movimento")],
        progress: { met: 0, total: 1 },
      }),
    ],
    gaps: [],
    videoCount: 0,
    syntheses: [],
    actions: [],
    ...overrides,
  };
}

function makeProfile(): ProfilePaths {
  const dataDir = mkdtempSync(join(tmpdir(), "learning-os-bookshelf-"));
  const paths = profilePaths(dataDir, "default");
  ensureProfile(paths);
  return paths;
}

function cleanup(paths: ProfilePaths): void {
  rmSync(paths.dir, { recursive: true, force: true });
}

describe("S-209 — Biblioteca as a bookshelf", () => {
  it("the shelf shows one card per source and no chapter list", async () => {
    const dom = setup("#/biblioteca");
    const library = await loadLibrary();
    const body = dom.document.createElement("div");

    library.renderLibrary(materialsView(), body, () => {});

    const cards = nodesWithClass(body, "library-card");
    assert.equal(cards.length, 2, "one card per imported source");
    const [first, second] = cards;
    assert.ok(first !== undefined && second !== undefined, "both cards are drawn");
    assert.match(first.textContent, /Estruturas de dados/, "the newest material comes first");
    assert.match(second.textContent, /Mecânica/);
    assert.equal(nodesWithClass(body, "library-chapters").length, 0, "the shelf has no chapter list");
    assert.equal(nodesWithClass(body, "library-chapter").length, 0, "not even one chapter row");
    assert.ok(!body.textContent.includes("1. Introdução"), "chapter titles stay on the material page");
    assert.match(first.textContent, /livro/);
    assert.match(first.textContent, /1\/2 objetivos/);
    assert.match(first.textContent, /último estudo 12\/12\/2026/);
    assert.ok(
      allNodes(first).some((node) => node.tag === "img" && node.classList.contains("library-card-cover")),
      "a visible source shows its page-1 cover",
    );
  });

  it("a source whose title is empty or 'fonte' is shown by its file name", () => {
    const paths = makeProfile();
    try {
      const evidence = new SqliteEvidenceStore(paths.evidenceDb);
      try {
        evidence.addSource({
          sourceId: "mechanics",
          hash: "hash-mechanics",
          role: "primary",
          authority: 1,
          lineage: "independent",
          origin: "An Introduction to Mechanics.pdf",
          pages: 600,
        });
        evidence.addSource({
          sourceId: "apostila",
          hash: "hash-apostila",
          role: "primary",
          authority: 1,
          lineage: "independent",
          title: "fonte",
          origin: "Apostila de Física.pdf",
          pages: 40,
        });
      } finally {
        evidence.close();
      }

      const view = loadView(paths, "materials") as unknown as MaterialsView;
      const titles = new Map(view.sources.map((source) => [source.sourceId, source.title]));
      assert.equal(titles.get("mechanics"), "An Introduction to Mechanics");
      assert.equal(titles.get("apostila"), "Apostila de Física");
    } finally {
      cleanup(paths);
    }
  });

  it("the material menu offers the cleanup only when front matter exists", async () => {
    const dom = setup("#/biblioteca/livro-a");
    const library = await loadLibrary();

    const without = dom.document.createElement("div");
    library.renderLibrary(
      materialsView({
        sources: [materialSource({ chapters: [chapter(1, "1. Introdução")], chapterCount: 1 })],
      }),
      without,
      () => {},
    );
    const withoutMenu = allNodes(without).find((node) => node.getAttribute("aria-label") === "Menu da fonte");
    assert.ok(withoutMenu !== undefined, "the material page has its ⋯ menu");
    withoutMenu.dispatchEvent({ type: "click" });
    assert.equal(
      allNodes(without).some(
        (node) => node.tag === "button" && node.textContent === "Limpar seções de sumário e índice",
      ),
      false,
      "no cleanup is offered without front or back matter chapters",
    );

    const body = dom.document.createElement("div");
    const commands: string[] = [];
    library.renderLibrary(
      materialsView({
        sources: [
          materialSource({
            chapters: [chapter(1, "1. Introdução"), chapter(2, "Contents", true)],
            chapterCount: 1,
          }),
        ],
      }),
      body,
      (command) => commands.push(command),
    );
    const menu = allNodes(body).find((node) => node.getAttribute("aria-label") === "Menu da fonte");
    assert.ok(menu !== undefined, "the material page has its ⋯ menu");
    menu.dispatchEvent({ type: "click" });
    const cleanup = allNodes(body).find(
      (node) => node.tag === "button" && node.textContent === "Limpar seções de sumário e índice",
    );
    assert.ok(cleanup !== undefined, "the cleanup appears when front or back matter exists");
    assert.equal(cleanup.getAttribute("data-command"), "library chapters");
    cleanup.dispatchEvent({ type: "click" });
    assert.deepEqual(commands, ["/library chapters livro-a --prune"]);
  });

  it("the material page lists main chapters and folds front and back matter", async () => {
    const dom = setup("#/biblioteca/livro-a");
    const library = await loadLibrary();
    const body = dom.document.createElement("div");

    library.renderLibrary(
      materialsView({
        sources: [
          materialSource({
            chapters: [
              chapter(1, "1. Introdução"),
              chapter(2, "Contents", true),
              chapter(3, "2. Movimento"),
              chapter(4, "Index", true),
            ],
            chapterCount: 2,
          }),
        ],
      }),
      body,
      () => {},
    );

    const mainLists = nodesWithClass(body, "library-chapters").filter(
      (node) => !node.classList.contains("library-other-sections-list"),
    );
    assert.equal(mainLists.length, 1, "the main chapter list is drawn once");
    assert.match(mainLists[0]?.textContent ?? "", /Introdução/);
    assert.match(mainLists[0]?.textContent ?? "", /Movimento/);
    assert.ok(!(mainLists[0]?.textContent ?? "").includes("Contents"), "contents is not a chapter");
    assert.ok(!(mainLists[0]?.textContent ?? "").includes("Index"), "the index is not a chapter");

    const folded = allNodes(body).find(
      (node) => node.tag === "details" && node.classList.contains("library-other-sections"),
    );
    assert.ok(folded !== undefined, "front and back matter is folded under 'outras seções'");
    assert.equal(folded.open, false, "the folded section starts collapsed");
    assert.match(folded.textContent, /outras seções \(2\)/);
    assert.match(folded.textContent, /Contents/);
    assert.match(folded.textContent, /Index/);

    assert.deepEqual(
      ["Capítulos", "Perguntas", "Figuras", "Histórico"].filter((label) => !body.textContent.includes(label)),
      [],
      "the material page keeps its four tabs",
    );
  });

  it("while the source is hidden the card has no cover and the page has no source text", async () => {
    const paths = makeProfile();
    try {
      const evidence = new SqliteEvidenceStore(paths.evidenceDb);
      try {
        evidence.addSource({
          sourceId: "livro-a",
          hash: "hash-livro-a",
          role: "primary",
          authority: 1,
          lineage: "independent",
          title: "Estruturas de dados",
          pages: 60,
        });
        evidence.setChapters("livro-a", [
          { ord: 1, title: "1. Introdução", startPage: 1, endPage: 20, origin: "manual" },
          { ord: 2, title: "Contents", startPage: 21, endPage: 24, origin: "outline" },
        ]);
        evidence.addAsset({
          assetId: "fig-1",
          figureClass: "original_source_figure",
          file: "fig-1.png",
          sha256: "sha256-fig-1",
          sourceId: "livro-a",
          locator: "p. 10",
        });
      } finally {
        evidence.close();
      }

      const hidden = loadView(paths, "materials") as unknown as MaterialsView;
      assert.equal(hidden.closed, true, "a profile without visible harness state fails closed");
      assert.deepEqual(
        hidden.sources[0]?.cover,
        { kind: "page", page: 1, url: "/api/source/livro-a/cover.png" },
        "the view names the cover route and the route decides the closure",
      );
      assert.equal(hidden.sources[0]?.figureList, undefined, "no figure list while closed");

      const library = await loadLibrary();
      const dom = setup("#/biblioteca");
      const shelf = dom.document.createElement("div");
      library.renderLibrary(hidden, shelf, () => {});
      assert.equal(
        allNodes(shelf).filter((node) => node.tag === "img").length,
        1,
        "the shelf still points at the cover route",
      );
      assert.equal(
        nodesWithClass(shelf, "library-card-cover-placeholder").length,
        0,
        "the initials placeholder is gone",
      );

      dom.window.location.hash = "#/biblioteca/livro-a";
      const page = dom.document.createElement("div");
      library.renderLibrary(hidden, page, () => {});
      assert.equal(allNodes(page).filter((node) => node.tag === "img").length, 0, "the page renders no source text");
      assert.equal(nodesWithClass(page, "library-figure-thumb").length, 0, "and no figure");
    } finally {
      cleanup(paths);
    }
  });

  it("Estudar este material sends study for that source", async () => {
    const dom = setup("#/biblioteca/livro-a");
    const library = await loadLibrary();
    const body = dom.document.createElement("div");
    const commands: string[] = [];

    library.renderLibrary(materialsView(), body, (command) => commands.push(command));

    const study = allNodes(body).find((node) => node.tag === "button" && node.textContent === "Estudar este material");
    assert.ok(study !== undefined, "the material page offers the primary study button");
    assert.equal(study.getAttribute("data-command"), "study", "S-197 keeps the command on its control");
    study.dispatchEvent({ type: "click" });

    assert.deepEqual(commands, ["/study livro-a"]);
  });

  it("cards fit the grid and the cover is at most 160px tall", async () => {
    const css = readFileSync(new URL("../../web/public/components.css", import.meta.url), "utf8").replace(
      /\/\*[\s\S]*?\*\//g,
      "",
    );
    const shelf = /\.library-shelf\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    assert.match(shelf, /grid-template-columns:\s*repeat\(auto-fill,\s*minmax\(200px,\s*1fr\)\)/);
    const cover = /\.library-card-cover\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    assert.match(cover, /max-height:\s*160px/);
    assert.match(cover, /object-fit:\s*cover/);
    assert.match(cover, /object-position:\s*top/, "the cover is cropped from its top");
    const placeholderCss = /\.library-card-cover-placeholder\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    assert.match(placeholderCss, /height:\s*160px/, "the placeholder is as tall as the cover");

    const dom = setup("#/biblioteca");
    const library = await loadLibrary();
    const body = dom.document.createElement("div");
    library.renderLibrary(
      materialsView({
        sources: [
          materialSource({
            cover: { kind: "simple", page: 1, url: "/api/source/livro-a/cover.png" },
          }),
        ],
      }),
      body,
      () => {},
    );

    const simple = nodesWithClass(body, "library-card-cover-simple")[0];
    assert.ok(simple !== undefined, "the simple cover keeps the cover box");
    assert.ok(simple.classList.contains("library-card-cover"), "and the S-216 height limit");
    assert.match(simple.textContent, /Estruturas de dados/);
    assert.ok(!body.textContent.includes("sem capa"), "the cover no longer says sem capa");
  });

  it("a chapter shows one number and a sentence-case title", async () => {
    assert.equal(materialChapterTitle("1 VECTORS AND KINEMATICS"), "1 Vectors and kinematics");
    assert.equal(materialChapterTitle("3 SI UNITS AND DNA"), "3 SI units and DNA");
    assert.equal(materialChapterTitle("1. Introdução"), "1. Introdução", "a dotted prefix is not the book's number");

    const lines = materialChapterLines([
      chapter(1, "Contents"),
      chapter(2, "Primeiro capítulo"),
      chapter(3, "Segundo capítulo"),
      chapter(4, "Terceiro capítulo"),
      chapter(5, "Quarto capítulo"),
      chapter(6, "1 VECTORS AND KINEMATICS"),
    ]);
    const target = lines[5];
    assert.equal(target?.number, 5, "the outline position counts main chapters only");
    assert.equal(target?.title, "1 Vectors and kinematics");

    const dom = setup("#/biblioteca/livro-a");
    const library = await loadLibrary();
    const body = dom.document.createElement("div");
    const commands: string[] = [];
    library.renderLibrary(
      materialsView({ sources: [materialSource({ chapters: lines, chapterCount: 5 })] }),
      body,
      (command) => commands.push(command),
    );

    const row = nodesWithClass(body, "library-chapter").find((node) => node.textContent.includes("Vectors"));
    assert.ok(row !== undefined, "the chapter is on the material page");
    const label = allNodes(row).find((node) => node.classList.contains("library-chapter-line"));
    assert.match(label?.textContent ?? "", /^Cap\. 5 · 1 Vectors and kinematics · /);
    const generate = allNodes(row).find((node) => node.tag === "button" && node.textContent === "Gerar perguntas");
    assert.ok(generate !== undefined, "the chapter still offers its command");
    generate.dispatchEvent({ type: "click" });
    assert.deepEqual(commands, ["/library items livro-a --chapter 6"], "the command keeps the stored ord");
  });

  it("a chapter without items says sem perguntas", async () => {
    const dom = setup("#/biblioteca/livro-a");
    const library = await loadLibrary();
    const body = dom.document.createElement("div");
    const empty: MaterialChapterLine = {
      ...chapter(1, "Tópicos avançados"),
      itemCount: 0,
      targetCount: 0,
      targetId: null,
      met: 0,
    };
    const full: MaterialChapterLine = { ...chapter(2, "Árvores"), itemCount: 3, targetCount: 3, met: 2 };
    library.renderLibrary(materialsView({ sources: [materialSource({ chapters: [empty, full] })] }), body, () => {});

    const labels = nodesWithClass(body, "library-chapter-line").map((node) => node.textContent);
    const emptyLine = labels.find((text) => text.includes("Tópicos avançados")) ?? "";
    assert.match(emptyLine, /sem perguntas/);
    assert.doesNotMatch(emptyLine, /0 de 0 objetivos/);
    assert.doesNotMatch(emptyLine, /objetivos/, "a chapter with no targets prints no target count");
    const fullLine = labels.find((text) => text.includes("Árvores")) ?? "";
    assert.match(fullLine, /2 de 3 objetivos/);
  });

  it("library gaps are folded and exclude demo targets and edital objects", async () => {
    const demoTargets = [
      "ponder-bragg-2theta",
      "adicao-tres-grupos",
      "en-vocab-science",
      "es-listening",
      "callister-cap4-reconhecer",
    ].map((targetId) => ({ targetId, statement: targetId }));
    const demoGaps = demoTargets.map((target) => ({
      kind: "no_source" as const,
      label: target.targetId,
      discipline: null,
      origin: "catalog" as const,
    }));
    const kept = learnerGapLines(demoGaps, demoTargets, null);
    assert.deepEqual(
      kept.map((gap) => gap.label),
      ["callister-cap4-reconhecer"],
      "the language, arithmetic and Ponder demos never reach the shelf",
    );

    const edital = learnerGapLines(
      [{ kind: "no_source", label: "Árvores AVL", discipline: null, origin: "edital", profileId: "enade-2026" }],
      [{ targetId: "enade-2026-avl", statement: "Árvores AVL" }],
      null,
      [{ profileId: "enade-2026", title: "ENADE 2026" }],
    );
    assert.equal(edital[0]?.profileTitle, "ENADE 2026");

    const dom = setup("#/biblioteca");
    const library = await loadLibrary();
    const body = dom.document.createElement("div");
    library.renderLibrary(
      materialsView({
        gaps: [
          {
            kind: "no_source",
            label: "ponder-bragg-2theta",
            discipline: "Cristalografia",
            origin: "catalog",
            demo: true,
          },
          {
            kind: "thin_source",
            label: "avl",
            discipline: "Ciência de dados",
            origin: "catalog",
            statement: "Árvores AVL",
          },
          {
            kind: "no_source",
            label: "AVL",
            discipline: null,
            origin: "edital",
            profileId: "enade-2026",
            profileTitle: "ENADE 2026",
          },
          {
            kind: "no_source",
            label: "Compiladores",
            discipline: null,
            origin: "edital",
            profileId: "enade-2026",
            profileTitle: "ENADE 2026",
          },
        ],
      }),
      body,
      () => {},
    );

    const section = allNodes(body).find((node) => node.tag === "details" && node.classList.contains("library-gaps"));
    assert.ok(section !== undefined, "the gaps are one folded section");
    assert.equal(section.open, false, "it starts collapsed");
    assert.match(section.textContent, /O que ainda falta na biblioteca \(3\)/);
    assert.ok(!section.textContent.includes("ponder-bragg-2theta"), "demo fixtures stay out");
    assert.match(section.textContent, /2 objetos do ENADE 2026 sem fonte/);
    assert.ok(!section.textContent.includes("Compiladores"), "each edital object is not a row");
    const link = allNodes(section).find((node) => node.tag === "a" && node.textContent.includes("Concursos"));
    assert.equal(link?.href, "#/concursos/estudar", "the count links to Concursos");

    const shelf = nodesWithClass(body, "library-shelf")[0];
    assert.ok(shelf !== undefined, "the section stays under the shelf");
    const order = allNodes(body);
    assert.ok(order.indexOf(shelf) < order.indexOf(section), "the folded gaps come after the cards");
  });
});
