/**
 * S-207 — the header speaks Portuguese, the file picker is one button.
 *
 * Pi's status line (`fase=Diagnose · fonte=hidden · …`) used to reach the web
 * header verbatim. The header now shows plain words; the raw line stays in the
 * technical card. Biblioteca's native file input keeps working with the "Abrir
 * arquivo" button without painting a second control.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  id: string;
  type: string;
  title: string;
  hidden: boolean;
  open: boolean;
  value: string;
  href: string;
  selected: boolean;
  clickCount: number;
  attrs: Record<string, string>;
  children: FakeNode[];
  listeners: Map<string, (event?: unknown) => unknown>;
  append(...nodes: FakeNode[]): void;
  replaceChildren(...nodes: FakeNode[]): void;
  setAttribute(name: string, value: string): void;
  addEventListener(type: string, listener: (event?: unknown) => unknown): void;
  dispatch(type: string): void;
  click(): void;
}

interface FakeDocument {
  createElement(tag: string): FakeNode;
}

interface AppModule {
  headerStatusText(status: string | null, session?: { mode?: string } | null): string | null;
}

interface WidgetCardModule {
  renderWidgetCard(
    container: FakeNode,
    state: { status?: string | null; lines?: string[] },
    documentRef?: FakeDocument,
    options?: { technical?: boolean },
  ): FakeNode;
}

interface LibraryModule {
  renderLibrary(view: unknown, body: FakeNode, onCommand: (command: string) => void): void;
}

const APP_URL = new URL("../../web/public/app.js", import.meta.url).href;
const WIDGET_URL = new URL("../../web/public/widget-card.js", import.meta.url).href;
const LIBRARY_URL = new URL("../../web/public/areas/biblioteca.js", import.meta.url).href;
const COMPONENTS_CSS = new URL("../../web/public/components.css", import.meta.url);

function fakeNode(tag: string): FakeNode {
  return {
    tag,
    className: "",
    textContent: "",
    id: "",
    type: "",
    title: "",
    hidden: false,
    open: false,
    value: "",
    href: "",
    selected: false,
    clickCount: 0,
    attrs: {},
    children: [],
    listeners: new Map(),
    append(...nodes: FakeNode[]): void {
      this.children.push(...nodes);
    },
    replaceChildren(...nodes: FakeNode[]): void {
      this.children = nodes;
    },
    setAttribute(name: string, value: string): void {
      this.attrs[name] = value;
    },
    addEventListener(type: string, listener: (event?: unknown) => unknown): void {
      this.listeners.set(type, listener);
    },
    dispatch(type: string): void {
      this.listeners.get(type)?.();
    },
    click(): void {
      this.clickCount += 1;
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

function findAll(root: FakeNode, predicate: (node: FakeNode) => boolean): FakeNode[] {
  const found: FakeNode[] = [];
  for (const child of root.children) {
    if (predicate(child)) found.push(child);
    found.push(...findAll(child, predicate));
  }
  return found;
}

function textOf(node: FakeNode): string {
  return [node.textContent, ...node.children.map(textOf)].filter((part) => part.length > 0).join("\n");
}

function libraryView(): Record<string, unknown> {
  return {
    area: "library",
    closed: false,
    disciplines: [],
    sources: [],
    gaps: [],
    videoCount: 0,
    syntheses: [],
    actions: [],
  };
}

describe("S-207 — the header speaks Portuguese", () => {
  it("the header never shows fase= or fonte= outside detalhes técnicos", async () => {
    const app = (await import(APP_URL)) as AppModule;
    const widgetCard = (await import(WIDGET_URL)) as WidgetCardModule;
    const documentRef = fakeDocument();

    const diagnostic = "fase=Diagnose · fonte=hidden · hint=none · slots=1/3";
    const studying = "fase=Input · fonte=hidden · hint=none · slots=1/3";
    const reading = "fase=Target · fonte=visible · hint=none · slots=0/3";

    const headers = [diagnostic, studying, reading].map((status) => app.headerStatusText(status));
    assert.deepEqual(headers, ["treino em andamento", "estudando · fonte fechada", "lendo · fonte aberta"]);
    for (const header of headers) {
      assert.ok(header !== null);
      assert.doesNotMatch(header, /fase=|fonte=/, "the engine tokens never reach the header");
    }
    assert.equal(
      app.headerStatusText(studying, { mode: "diagnostic" }),
      "treino em andamento",
      "any phase of a diagnostic reads as a running training",
    );

    const technical = fakeNode("div");
    widgetCard.renderWidgetCard(technical, { status: diagnostic }, documentRef, { technical: true });
    assert.match(textOf(technical), /fase=Diagnose/, "the raw line lives under detalhes técnicos");
    assert.match(textOf(technical), /fonte=hidden/);

    const plain = fakeNode("div");
    widgetCard.renderWidgetCard(plain, { status: diagnostic }, documentRef, { technical: false });
    assert.doesNotMatch(textOf(plain), /fase=|fonte=/, "the plain card stays free of engine tokens");
  });

  it("the Biblioteca file input is visually hidden and reachable by the Escolher arquivo button", async () => {
    const globals = globalThis as unknown as { document: FakeDocument; window: { location: { hash: string } } };
    globals.document = fakeDocument();
    globals.window = { location: { hash: "#/biblioteca" } };

    const library = (await import(LIBRARY_URL)) as LibraryModule;
    const body = fakeNode("div");
    library.renderLibrary(libraryView(), body, () => {});

    const input = findAll(body, (node) => node.tag === "input" && node.type === "file")[0];
    assert.ok(input, "the native input stays in the DOM");
    assert.match(input.className, /\bvisually-hidden\b/, "the input is visually hidden, not removed");
    assert.equal(input.hidden, false, "the input is not display:none/hidden");

    const open = findAll(body, (node) => node.tag === "button" && node.textContent === "Escolher arquivo")[0];
    assert.ok(open, "the Escolher arquivo button is the only visible picker");
    open.dispatch("click");
    assert.equal(input.clickCount, 1, "the button opens the native picker");

    const css = readFileSync(COMPONENTS_CSS, "utf8");
    const block = /\.visually-hidden\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    assert.match(block, /position:\s*absolute/);
    assert.match(block, /clip-path:\s*inset\(50%\)/);
    assert.match(block, /overflow:\s*hidden/);
    assert.doesNotMatch(block, /display:\s*none/, "screen readers and click() still reach the input");
  });
});
