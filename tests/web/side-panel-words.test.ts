/**
 * S-191 — the side panel speaks plain Portuguese and never prints internal ids.
 *
 * The page is driven with the same tiny fake document the other web tests use.
 * The widget card is the session card: plain by default, technical only when
 * "detalhes técnicos" is open. The Biblioteca area is checked for titles and
 * gap statements instead of source/target ids, and the Configurações routine
 * must be the compact seven-day grid, not a long column of inputs.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  value: string;
  type: string;
  min: string;
  step: string;
  placeholder: string;
  hidden: boolean;
  href: string;
  selected: boolean;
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

interface WidgetCardModule {
  renderWidgetCard(
    container: FakeNode,
    state: { status?: string | null; lines?: string[] },
    documentRef?: FakeDocument,
    options?: { technical?: boolean },
  ): FakeNode;
  plainPanel(state: { status?: string | null; lines?: string[] }): {
    lines: string[];
  };
}

interface AppModule {
  plainContextForArea(area: string, state?: Record<string, unknown>): { title: string; lines: string[] };
}

interface LibraryModule {
  renderLibrary(view: unknown, body: FakeNode, onCommand: (command: string) => void): void;
}

interface ConfigModule {
  renderRoutineSection(
    view: unknown,
    container: FakeNode,
    documentRef: FakeDocument,
    handlers?: { onCommand?: (command: string) => void },
  ): unknown;
}

interface ViewModule {
  learnerGapLines(
    gaps: { kind: string; label: string; discipline: string | null; origin: string }[],
    targets: { targetId: string; statement: string }[],
    studiedTargetId: string | null,
  ): { label: string; statement?: string; demo?: boolean }[];
}

const APP_URL = new URL("../../web/public/app.js", import.meta.url).href;
const WIDGET_URL = new URL("../../web/public/widget-card.js", import.meta.url).href;
const LIBRARY_URL = new URL("../../web/public/areas/biblioteca.js", import.meta.url).href;
const CONFIG_URL = new URL("../../web/public/areas/config.js", import.meta.url).href;
const VIEW_URL = new URL("../../web/views/biblioteca.ts", import.meta.url).href;
const APP_CSS = new URL("../../web/public/app.css", import.meta.url);

const ENGINE_WORDS = /\b(?:hint|retry|vary|select_model|Diagnose|Intervene|Evaluate|hidden|sem_modelo)\b/;

function fakeNode(tag: string): FakeNode {
  return {
    tag,
    className: "",
    textContent: "",
    value: "",
    type: "",
    min: "",
    step: "",
    placeholder: "",
    hidden: false,
    href: "",
    selected: false,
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
      // Tests rebuild containers instead of removing nodes.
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

function installGlobals(hash = "#/biblioteca"): void {
  const globals = globalThis as unknown as { document: FakeDocument; window: { location: { hash: string } } };
  globals.document = fakeDocument();
  globals.window = { location: { hash } };
}

function textOf(node: FakeNode): string {
  if (node.hidden) return "";
  return [node.textContent, ...node.children.map(textOf)].join(" ");
}

function allNodes(node: FakeNode): FakeNode[] {
  return [node, ...node.children.flatMap(allNodes)];
}

function byClass(root: FakeNode, className: string): FakeNode[] {
  return allNodes(root).filter((node) => node.className.split(/\s+/).includes(className));
}

function libraryView(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    area: "library",
    closed: false,
    disciplines: [],
    sources: [],
    gaps: [],
    videoCount: 0,
    syntheses: [],
    actions: [],
    ...overrides,
  };
}

describe("S-191 — side panel in plain words", () => {
  it("the side panel never shows engine vocabulary outside detalhes técnicos", async () => {
    const widgetCard = (await import(WIDGET_URL)) as WidgetCardModule;
    const app = (await import(APP_URL)) as AppModule;
    const documentRef = fakeDocument();
    const state = {
      status: "fase=Diagnose · fonte=hidden · hint=none · slots=1/3",
      lines: [
        "NOW   Imperfeições nos Sólidos",
        "GAP   sem_modelo",
        "NEXT  hint | retry | vary | select_model",
        "orçamento: US$ 0,10 / US$ 0,50 sessão · US$ 1,00 / US$ 10,00 mês",
      ],
    };

    const plain = fakeNode("div");
    widgetCard.renderWidgetCard(plain, state, documentRef, { technical: false });
    const plainText = textOf(plain);
    assert.match(plainText, /Estudando: Imperfeições nos Sólidos · fonte fechada · 1 de 3 etapas/);
    assert.match(plainText, /Próximo passo: responder a pergunta/);
    assert.doesNotMatch(plainText, ENGINE_WORDS, "no engine vocabulary in the plain card");
    assert.match(plainText, /US\$ 0,10/, "the budget still reaches the learner");

    const plainContext = app.plainContextForArea("estudar", { sessionActive: true, ...state });
    assert.doesNotMatch(plainContext.lines.join(" "), ENGINE_WORDS);

    const technical = fakeNode("div");
    widgetCard.renderWidgetCard(technical, state, documentRef, { technical: true });
    const technicalText = textOf(technical);
    assert.match(technicalText, /Diagnose/, "the phase stays under detalhes técnicos");
    assert.match(technicalText, /hint \| retry/, "the allowed actions stay under detalhes técnicos");
  });

  it("sources and gaps are shown by title and statement, never by id", async () => {
    installGlobals();
    const library = (await import(LIBRARY_URL)) as LibraryModule;
    const body = fakeNode("div");

    library.renderLibrary(
      libraryView({
        sources: [
          {
            sourceId: "callister",
            title: "Callister — Ciência e Engenharia de Materiais",
            discipline: "Materiais",
            blocks: 40,
            figureCount: 0,
            chapterCount: 0,
            chapters: [],
            itemCount: 0,
            progress: { met: 0, total: 0 },
            actions: [],
          },
        ],
        gaps: [
          {
            kind: "no_source",
            label: "ponder-bragg-2theta",
            statement: "Calcular d_hkl cúbico, θ e 2θ pela Lei de Bragg",
            discipline: "Cristalografia",
            origin: "catalog",
          },
        ],
        syntheses: [
          {
            synthesisId: "syn-0001",
            targetId: "ponder-bragg-2theta",
            targetStatement: "Lei de Bragg para Cu (111)",
            version: 1,
            status: "draft",
            sourceIds: ["callister"],
            statementCount: 0,
          },
        ],
      }),
      body,
      () => {},
    );

    const text = textOf(body);
    assert.match(text, /Callister — Ciência e Engenharia de Materiais/);
    assert.doesNotMatch(text, /callister/, "the source id is not printed");
    assert.match(text, /Calcular d_hkl cúbico/);
    assert.doesNotMatch(text, /ponder-bragg-2theta/, "the gap target id is not printed");
    assert.match(text, /Lei de Bragg para Cu \(111\)/);
    assert.doesNotMatch(text, /syn-0001/, "the synthesis id is not printed");

    // S-191 — a space between the gap line and its link, or the words run
    // together ("sem fonteprocurar fontes").
    const gapItem = byClass(body, "library-gap")[0];
    assert.ok(gapItem, "the gap is listed");
    const lineAt = gapItem.children.findIndex((node) => node.textContent.includes("sem fonte"));
    assert.ok(lineAt !== -1, "the gap line carries the kind");
    assert.equal(gapItem.children[lineAt + 1]?.textContent, " ", "a space separates the line from the link");

    // S-191 — the title is not source text: a closed source still shows it;
    // only the blocks stay closed.
    const closedBody = fakeNode("div");
    library.renderLibrary(
      libraryView({
        closed: true,
        sources: [
          {
            sourceId: "callister",
            title: "Callister caps 4–5",
            discipline: "Materiais",
            blocks: 40,
            figureCount: 0,
            chapterCount: 0,
            chapters: [],
            itemCount: 0,
            progress: { met: 0, total: 0 },
            actions: [],
          },
        ],
      }),
      closedBody,
      () => {},
    );
    const heading = allNodes(closedBody).find((node) => node.tag === "h3" && node.textContent === "Callister caps 4–5");
    assert.ok(heading, "the heading is the source title, not 'fonte fechada'");
    assert.doesNotMatch(textOf(closedBody), /callister-4-5/, "the source id is never the heading");
  });

  it("demo catalog targets are hidden from learner lists", async () => {
    installGlobals();
    const library = (await import(LIBRARY_URL)) as LibraryModule;
    const view = (await import(VIEW_URL)) as ViewModule;
    const body = fakeNode("div");

    library.renderLibrary(
      libraryView({
        gaps: [
          {
            kind: "no_source",
            label: "ponder-bragg-2theta",
            statement: "Calcular d_hkl cúbico, θ e 2θ pela Lei de Bragg",
            discipline: "Cristalografia",
            origin: "catalog",
            demo: true,
          },
          {
            kind: "no_source",
            label: "CT-4",
            statement: "Imperfeições nos Sólidos",
            discipline: "Materiais",
            origin: "catalog",
          },
        ],
      }),
      body,
      () => {},
    );
    const text = textOf(body);
    assert.doesNotMatch(text, /Calcular d_hkl cúbico/, "the fixture target stays out of the list");
    assert.match(text, /Imperfeições nos Sólidos/, "a real gap still shows its statement");

    const gaps = [
      { kind: "no_source", label: "ponder-bragg-2theta", discipline: "Cristalografia", origin: "catalog" },
      { kind: "no_source", label: "callister-4-5", discipline: "Materiais", origin: "catalog" },
    ];
    const targets = [
      { targetId: "ponder-bragg-2theta", statement: "Calcular d_hkl cúbico" },
      { targetId: "callister-4-5", statement: "Imperfeições nos Sólidos" },
    ];

    const idle = view.learnerGapLines(gaps, targets, null);
    assert.deepEqual(
      idle.map((gap) => gap.label),
      ["callister-4-5"],
      "fixture targets are not shown while the learner is elsewhere",
    );
    assert.equal(idle[0]?.statement, "Imperfeições nos Sólidos", "the real gap carries its statement");

    const studied = view.learnerGapLines(gaps, targets, "ponder-bragg-2theta");
    assert.deepEqual(
      studied.map((gap) => gap.label),
      ["ponder-bragg-2theta", "callister-4-5"],
      "the fixture appears once the learner studies it",
    );
  });

  it("rotina renders as a seven-day grid", async () => {
    const config = (await import(CONFIG_URL)) as ConfigModule;
    const body = fakeNode("div");
    const documentRef = fakeDocument();
    const days = [
      { weekday: 1, key: "seg", label: "segunda", minutes: 60, start: "19:00", end: "20:00" },
      { weekday: 2, key: "ter", label: "terça", minutes: 0, start: null, end: null },
    ];

    config.renderRoutineSection(
      {
        area: "config.rotina",
        timeZone: "UTC",
        now: "2026-12-01T12:00:00.000Z",
        weeklyMinutes: 60,
        days,
        exceptions: [{ date: "2026-12-10", minutes: 0, slots: [], text: "—" }],
        actions: [],
      },
      body,
      documentRef,
      { onCommand: () => {} },
    );

    const grid = byClass(body, "routine-grid")[0];
    assert.ok(grid, "the week is a grid");
    assert.equal(byClass(grid, "routine-day").length, 7, "seven days, even when the view sends fewer");
    assert.match(textOf(body), /10\/12\/2026/, "the exceptions list stays below the grid");

    const css = readFileSync(APP_CSS, "utf8");
    const block = /\.routine-grid\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    assert.match(block, /display:\s*grid/);
    assert.match(block, /grid-template-columns:\s*repeat\(7,\s*minmax\(0,\s*1fr\)\)/);
  });
});
