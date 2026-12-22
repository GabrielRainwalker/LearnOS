/**
 * S-146 — the Biblioteca screen: chapters and items, the chapter split screen,
 * the shared discipline filter and the gaps notice.
 *
 * The area module is a plain ES module, so the test drives it with a tiny fake
 * document (the same style as `tests/web/shell.test.ts`) and a fake `window`
 * whose `location.hash` holds the chosen discipline.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { ensureProfile, profilePaths } from "../../src/state/profiles.ts";
import { loadView } from "../../web/views.ts";

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  href: string;
  value: string;
  type: string;
  selected: boolean;
  hidden: boolean;
  attrs: Record<string, string>;
  children: FakeNode[];
  listeners: Record<string, (() => void)[]>;
  append(...nodes: FakeNode[]): void;
  replaceChildren(...nodes: FakeNode[]): void;
  setAttribute(name: string, value: string): void;
  addEventListener(type: string, listener: () => void): void;
  remove(): void;
  dispatch(type: string): void;
}

interface FakeDocument {
  createElement(tag: string): FakeNode;
}

interface LibraryChapter {
  ord: number;
  title: string;
  startPage: number;
  endPage: number;
  itemCount: number;
  targetCount: number;
  targetId: string | null;
  met: number;
}

interface LibrarySource {
  sourceId: string;
  title?: string;
  discipline: string | null;
  blocks: number;
  figureCount: number;
  chapterCount: number;
  chapters: LibraryChapter[];
  itemCount: number;
  progress: { met: number; total: number };
  actions: { label: string; command: string }[];
}

interface LibraryGap {
  kind: "no_source" | "thin_source";
  label: string;
  discipline: string | null;
  origin: "catalog" | "edital";
  profileId?: string;
}

interface LibraryView {
  area: "library";
  closed: boolean;
  disciplines: string[];
  sources: LibrarySource[];
  gaps: LibraryGap[];
  videoCount: number;
  syntheses: unknown[];
  actions: { label: string; command: string }[];
}

interface LibraryModule {
  renderLibrary(view: LibraryView, body: FakeNode, onCommand: (command: string) => void): void;
}

interface FilterModule {
  selectedDiscipline(hash: string): string | null;
  disciplineHash(hash: string, discipline: string | null): string;
}

const LIBRARY_URL = new URL("../../web/public/areas/biblioteca.js", import.meta.url).href;
const FILTER_URL = new URL("../../web/public/discipline-filter.js", import.meta.url).href;

function fakeNode(tag: string): FakeNode {
  return {
    tag,
    className: "",
    textContent: "",
    href: "",
    value: "",
    type: "",
    selected: false,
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
    remove(): void {
      // The renderer rebuilds a container instead of removing nodes, so a
      // removal never happens; keeping the method makes the fake complete.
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

function installGlobals(hash = "#/biblioteca"): { document: FakeDocument; location: { hash: string } } {
  const document = fakeDocument();
  const location = { hash };
  const globals = globalThis as unknown as { document: FakeDocument; window: { location: { hash: string } } };
  globals.document = document;
  globals.window = { location };
  return { document, location };
}

function textOf(node: FakeNode): string {
  if (node.hidden) return "";
  return [node.textContent, ...node.children.map(textOf)].join(" ");
}

function allNodes(node: FakeNode): FakeNode[] {
  return [node, ...node.children.flatMap(allNodes)];
}

function buttonByText(root: FakeNode, label: string): FakeNode {
  const found = allNodes(root).find((node) => node.tag === "button" && node.textContent === label);
  assert.ok(found !== undefined, `missing button '${label}'`);
  return found;
}

function chapter(ord: number, title: string, startPage: number, endPage: number, itemCount: number): LibraryChapter {
  return {
    ord,
    title,
    startPage,
    endPage,
    itemCount,
    targetCount: itemCount > 0 ? 2 : 0,
    targetId: itemCount > 0 ? `livro-a-cap${ord}-reconhecer` : null,
    met: itemCount > 0 ? 1 : 0,
  };
}

function source(sourceId: string, title: string, discipline: string): LibrarySource {
  const chapters = [chapter(1, "Capítulo 1", 1, 38, 12), chapter(2, "Capítulo 2", 39, 81, 0)];
  return {
    sourceId,
    title,
    discipline,
    blocks: 40,
    figureCount: 0,
    chapterCount: chapters.length,
    chapters,
    itemCount: 12,
    progress: { met: 1, total: 2 },
    actions: [{ label: "revisar", command: `/library review ${sourceId}` }],
  };
}

function view(overrides: Partial<LibraryView> = {}): LibraryView {
  return {
    area: "library",
    closed: false,
    disciplines: ["Ciência de dados", "Física"],
    sources: [source("livro-a", "Estruturas de dados", "Ciência de dados"), source("livro-b", "Mecânica", "Física")],
    gaps: [],
    videoCount: 0,
    syntheses: [],
    actions: [],
    ...overrides,
  };
}

async function loadLibrary(): Promise<LibraryModule> {
  return (await import(LIBRARY_URL)) as LibraryModule;
}

describe("S-146 — Biblioteca area", () => {
  it("the list shows chapters and items per chapter", async () => {
    installGlobals();
    const library = await loadLibrary();
    const body = fakeNode("div");

    library.renderLibrary(
      view({ sources: [source("livro-a", "Estruturas de dados", "Ciência de dados")] }),
      body,
      () => {},
    );
    const text = textOf(body);

    assert.match(text, /Estruturas de dados/);
    assert.match(text, /2 capítulos/);
    assert.match(text, /Capítulo 1/);
    assert.match(text, /1–38/);
    assert.match(text, /12 itens/);
    assert.match(text, /sem itens/);
    assert.match(text, /1\/2 objetivos/);
  });

  it("a chapter offers Estudar and Gerar perguntas", async () => {
    installGlobals();
    const library = await loadLibrary();
    const body = fakeNode("div");
    const commands: string[] = [];

    library.renderLibrary(
      view({ sources: [source("livro-a", "Estruturas de dados", "Ciência de dados")] }),
      body,
      (command) => commands.push(command),
    );

    buttonByText(body, "Estudar").dispatch("click");
    allNodes(body)
      .find((node) => node.tag === "button" && node.textContent === "Gerar perguntas")
      ?.dispatch("click");

    assert.deepEqual(commands, ["/study livro-a-cap1-reconhecer", "/library items livro-a --chapter 1"]);
  });

  it("Dividir pela IA sends the auto command and shows the proposal for confirmation", async () => {
    installGlobals();
    const library = await loadLibrary();
    const body = fakeNode("div");
    const commands: string[] = [];

    library.renderLibrary(
      view({ sources: [source("livro-a", "Estruturas de dados", "Ciência de dados")] }),
      body,
      (command) => commands.push(command),
    );

    buttonByText(body, "Dividir pela IA").dispatch("click");
    assert.deepEqual(commands, ["/library chapters livro-a --auto"]);

    const text = textOf(body);
    assert.match(text, /Proposta da IA/);
    assert.match(text, /confira antes de salvar/);
  });

  it("Dividir à mão sends the manual chapter command", async () => {
    installGlobals();
    const library = await loadLibrary();
    const body = fakeNode("div");
    const commands: string[] = [];

    library.renderLibrary(
      view({ sources: [source("livro-a", "Estruturas de dados", "Ciência de dados")] }),
      body,
      (command) => commands.push(command),
    );

    buttonByText(body, "Dividir à mão").dispatch("click");
    const manual = allNodes(body).find(
      (node) => node.className === "library-chapter-editor" && textOf(node).includes("Dividir à mão"),
    );
    assert.ok(manual !== undefined, "the manual editor is shown");
    const save = allNodes(manual).find((node) => node.tag === "button" && node.textContent === "Salvar divisão");
    assert.ok(save !== undefined, "the manual editor offers Salvar divisão");
    save.dispatch("click");

    assert.deepEqual(commands, ['/library chapters livro-a --set "1|Capítulo 1|1-38" "2|Capítulo 2|39-81"']);
  });

  it("the discipline filter narrows the list and persists in the hash", async () => {
    const { location } = installGlobals("#/biblioteca?d=F%C3%ADsica");
    const library = await loadLibrary();
    const body = fakeNode("div");

    library.renderLibrary(view(), body, () => {});
    let text = textOf(body);
    assert.match(text, /Mecânica/);
    assert.ok(!text.includes("Estruturas de dados"), "only the Física source is listed");

    const filter = allNodes(body).find((node) => node.className.split(/\s+/).includes("discipline-filter"));
    assert.ok(filter !== undefined, "the filter renders the shared discipline filter");
    assert.ok(
      !allNodes(body).some((node) => node.className.split(/\s+/).includes("discipline-filter-select")),
      "the discipline filter is not a native select (S-191)",
    );
    assert.ok(
      allNodes(filter).some((node) => node.className.split(/\s+/).includes("choice-chip")),
      "the filter is a chip group (S-257)",
    );
    const option = allNodes(filter).find(
      (node) => node.className.split(/\s+/).includes("choice-chip") && textOf(node).trim() === "Ciência de dados",
    );
    assert.ok(option !== undefined, "the chips offer every discipline");
    option.dispatch("click");

    text = textOf(body);
    assert.match(text, /Estruturas de dados/);
    assert.ok(!text.includes("Mecânica"), "changed to the other discipline");
    assert.equal(location.hash, "#/biblioteca?d=Ci%C3%AAncia%20de%20dados");

    const filters = (await import(FILTER_URL)) as FilterModule;
    assert.equal(filters.selectedDiscipline(location.hash), "Ciência de dados");
    assert.equal(filters.selectedDiscipline("#/biblioteca"), null);
    assert.equal(filters.disciplineHash("#/biblioteca", null), "#/biblioteca");
  });

  it("the gaps notice lists no_source and thin_source gaps", async () => {
    installGlobals();
    const library = await loadLibrary();
    const body = fakeNode("div");
    const commands: string[] = [];

    library.renderLibrary(
      view({
        gaps: [
          {
            kind: "no_source",
            label: "Árvores AVL",
            discipline: null,
            origin: "edital",
            profileId: "enade-2026",
          },
          {
            kind: "thin_source",
            label: "avl",
            discipline: "Ciência de dados",
            origin: "catalog",
          },
        ],
      }),
      body,
      (command) => commands.push(command),
    );

    const text = textOf(body);
    assert.match(text, /Lacunas da biblioteca/);
    assert.match(text, /Árvores AVL/);
    assert.match(text, /sem fonte/);
    assert.match(text, /avl/);
    assert.match(text, /fonte rasa/);

    const studar = allNodes(body).find((node) => node.tag === "a" && node.href === "#/concursos/estudar");
    assert.ok(studar !== undefined, "edital gaps link to Concursos → Estudar");

    buttonByText(body, "ver cobertura").dispatch("click");
    assert.deepEqual(commands, ["/coverage"]);
  });

  it("biblioteca.lista reads chapters and item counts from the evidence store", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-biblioteca-"));
    try {
      const paths = profilePaths(dataDir, "default");
      ensureProfile(paths);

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
        evidence.addBlocks("livro-a", [
          { blockId: "b-1", locator: "p. 10", verbatim: "Uma árvore AVL é balanceada.", extractionConfidence: "high" },
        ]);
        evidence.setChapters("livro-a", [
          { ord: 1, title: "Capítulo 1", startPage: 1, endPage: 38, origin: "manual" },
          { ord: 2, title: "Capítulo 2", startPage: 39, endPage: 60, origin: "manual" },
        ]);
        evidence.addReadingItems([
          {
            itemId: "livro-a-cap1-reconhecer-1",
            sourceId: "livro-a",
            chapterOrd: 1,
            kind: "multiple_choice",
            category: "reconhecer",
            prompt: "O que é uma árvore AVL?",
            options: ["Balanceada", "Desbalanceada"],
            key: { kind: "multiple_choice", answer: "Balanceada" },
            citations: [{ blockId: "b-1", quote: "Uma árvore AVL é balanceada." }],
            origin: "ai",
          },
        ]);
      } finally {
        evidence.close();
      }

      const view = loadView(paths, "biblioteca.lista") as unknown as LibraryView;
      assert.equal(view.sources.length, 1);
      assert.equal(view.sources[0]?.chapterCount, 2);
      assert.equal(view.sources[0]?.itemCount, 1);
      assert.equal(view.sources[0]?.chapters[0]?.itemCount, 1);
      assert.equal(view.sources[0]?.chapters[1]?.itemCount, 0);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
