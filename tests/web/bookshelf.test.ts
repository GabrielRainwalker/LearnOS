/**
 * S-209 — the Biblioteca is a bookshelf.
 *
 * The shelf opens one card per imported source; the card opens
 * `#/biblioteca/<sourceId>`, whose tabs fold front and back matter away and
 * obey the S-113 closure. The view is read-only: it names the material, dates
 * the last attempt and leaves every write to the existing commands.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { ensureProfile, type ProfilePaths, profilePaths } from "../../src/state/profiles.ts";
import type { MaterialChapterLine, MaterialSourceLine, MaterialsView } from "../../web/views/biblioteca.ts";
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
    coverUrl: "/api/source/livro-a/page/1.png",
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
        coverUrl: "/api/source/livro-b/page/1.png",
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
    assert.match(first.textContent, /1\/2 alvos/);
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
      assert.equal(hidden.sources[0]?.coverUrl, null, "the view never names a page while closed");
      assert.equal(hidden.sources[0]?.figureList, undefined, "no figure list while closed");

      const library = await loadLibrary();
      const dom = setup("#/biblioteca");
      const shelf = dom.document.createElement("div");
      library.renderLibrary(hidden, shelf, () => {});
      assert.equal(allNodes(shelf).filter((node) => node.tag === "img").length, 0, "the shelf shows no page");
      assert.equal(nodesWithClass(shelf, "library-card-cover-placeholder").length, 1, "a neutral placeholder stays");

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
});
