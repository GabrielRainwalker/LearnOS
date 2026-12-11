/**
 * S-176 — visual fidelity: one set of components for every area.
 *
 * The page has no browser in the test suite, so the tests drive the pure
 * builders in `web/public/ui.js` with a tiny fake document and check the
 * sources of the area modules for controls that bypass those builders.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it, mock } from "node:test";

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  id: string;
  htmlFor: string;
  type: string;
  value: string;
  checked: boolean;
  hidden: boolean;
  attrs: Record<string, string>;
  children: FakeNode[];
  listeners: Record<string, (() => void)[]>;
  append(...nodes: FakeNode[]): void;
  replaceChildren(...nodes: FakeNode[]): void;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  addEventListener(type: string, listener: () => void): void;
  dispatch(type: string): void;
}

interface FakeDocument {
  createElement(tag: string): FakeNode;
}

interface UiModule {
  button(
    doc: FakeDocument,
    options: { label: string; kind?: string; className?: string; onClick?: () => void },
  ): FakeNode;
  input(doc: FakeDocument, options?: Record<string, unknown>): FakeNode;
  field(doc: FakeDocument, options: { label: string; hint?: string; control: FakeNode; id?: string }): FakeNode;
  loading(doc: FakeDocument, options?: { label?: string; onRetry?: () => void; timeoutMs?: number }): FakeNode;
}

interface AppModule {
  contextForArea(area: string, state?: Record<string, unknown>): { title: string; lines: string[] };
  renderContextColumn(container: FakeNode, area: string, state: Record<string, unknown>, doc: FakeDocument): FakeNode;
}

const UI_URL = new URL("../../web/public/ui.js", import.meta.url).href;
const APP_URL = new URL("../../web/public/app.js", import.meta.url).href;
const SHELL_URL = new URL("../../web/public/shell.js", import.meta.url).href;
const AREAS_DIR = new URL("../../web/public/areas/", import.meta.url);
const CSS_URL = new URL("../../web/public/components.css", import.meta.url);
const FIDELITY_URL = new URL("../../docs/design/v3.2/FIDELITY.md", import.meta.url);
const DESIGN_README_URL = new URL("../../docs/design/v3.2/README.md", import.meta.url);

let cachedUi: Promise<UiModule> | null = null;
function loadUi(): Promise<UiModule> {
  if (cachedUi === null) cachedUi = import(UI_URL) as Promise<UiModule>;
  return cachedUi;
}

function fakeNode(tag: string): FakeNode {
  return {
    tag,
    className: "",
    textContent: "",
    id: "",
    htmlFor: "",
    type: "",
    value: "",
    checked: false,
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
    getAttribute(name: string): string | null {
      return this.attrs[name] ?? null;
    },
    addEventListener(type: string, listener: () => void): void {
      this.listeners[type] = [...(this.listeners[type] ?? []), listener];
    },
    dispatch(type: string): void {
      for (const listener of this.listeners[type] ?? []) listener();
    },
  };
}

function fakeDocument(): FakeDocument {
  return { createElement: (tag: string) => fakeNode(tag) };
}

function textOf(node: FakeNode): string {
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

describe("S-176 — web components", () => {
  it("every area renders no button, input or select outside the ui.js builders", () => {
    const files = readdirSync(AREAS_DIR).filter((name) => name.endsWith(".js"));
    assert.ok(files.length >= 10, "the area modules are present");

    // `element(doc, "button", …)`, `domElement(doc, "select", …)` and
    // `createElement("input")` are the three shapes that bypass `ui.js`.
    const nativeControl =
      /(?:createElement|domElement|element)\s*\(\s*(?:[A-Za-z_$][\w$]*\s*,\s*)?["'](button|input|select|textarea)["']/g;

    for (const name of files) {
      const source = readFileSync(new URL(name, AREAS_DIR), "utf8");
      const found = [...source.matchAll(nativeControl)].map((match) => match[0]);
      assert.deepEqual(found, [], `${name} must build controls with ui.js, not raw elements`);
      assert.match(source, /ui\.js/, `${name} imports the shared component builders`);
    }
  });

  it("every field has a visible label linked to its control", async () => {
    const ui = await loadUi();
    const doc = fakeDocument();
    const control = ui.input(doc, { id: "limite-sessao" });
    const field = ui.field(doc, {
      label: "Limite por sessão (US$)",
      hint: "o tutor para quando o valor passa deste limite",
      control,
    });

    const label = field.children.find((child) => child.tag === "label");
    assert.ok(label, "the field renders a visible label");
    assert.equal(label.textContent, "Limite por sessão (US$)");
    assert.equal(label.htmlFor, "limite-sessao", "the label points at the control id");
    assert.equal(control.id, "limite-sessao");

    const hint = field.children.find((child) => child.tag === "p");
    assert.ok(hint, "the hint sits below the control");
    assert.match(hint.textContent, /limite/);
    assert.equal(hint.id, "limite-sessao-hint");
    assert.equal(control.getAttribute("aria-describedby"), "limite-sessao-hint");

    const order = field.children.map((child) => child.tag);
    assert.deepEqual(order, ["label", "input", "p"], "label above, hint below");
  });

  it("controls are at least 44px tall in components.css", () => {
    const css = readFileSync(CSS_URL, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
      selectors: (match[1] ?? "")
        .split(",")
        .map((selector) => selector.trim())
        .filter((selector) => selector.length > 0),
      body: match[2] ?? "",
    }));

    const heightOf = (selector: string): number | null => {
      for (const rule of rules) {
        if (!rule.selectors.includes(selector)) continue;
        const match = /min-height\s*:\s*([0-9.]+)(px|rem)/.exec(rule.body);
        if (match === null) continue;
        const value = Number(match[1]);
        return match[2] === "rem" ? value * 16 : value;
      }
      return null;
    };

    for (const selector of [".btn", ".input", ".select", ".textarea", ".switch", ".radio-card"]) {
      const height = heightOf(selector);
      assert.ok(height !== null, `${selector} declares a min-height`);
      assert.ok(height >= 44, `${selector} is at least 44px tall (got ${height})`);
    }
  });

  it("the context column is never empty for any area", async () => {
    const app = (await import(APP_URL)) as AppModule;
    const shell = (await import(SHELL_URL)) as { MENU: { id: string }[] };
    const doc = fakeDocument();

    for (const area of [...shell.MENU.map((entry) => entry.id), "estudar", "desconhecida"]) {
      const context = app.contextForArea(area, {});
      assert.ok(context.title.trim().length > 0, `${area} has a context title`);
      assert.ok(
        context.lines.some((line) => line.trim().length > 0),
        `${area} has at least one context line`,
      );

      const column = fakeNode("aside");
      app.renderContextColumn(column, area, {}, doc);
      assert.ok(textOf(column).trim().length > 0, `${area} paints a non-empty context column`);
    }

    const studying = app.contextForArea("estudar", {
      status: "fase=explain · fonte=hidden · hint=none · slots=1/3",
      widget: ["NOW   bragg-law", "CAPÍTULO 2 · Estruturas"],
    });
    const text = studying.lines.join(" ");
    assert.match(text, /fase=explain/);
    assert.match(text, /slots=1\/3/);
    assert.match(text, /bragg-law/);
  });

  it("a loading state turns into an error with retry after 10 seconds", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const ui = await loadUi();
      const doc = fakeDocument();
      let retried = 0;
      const loading = ui.loading(doc, { onRetry: () => (retried += 1) });

      assert.match(textOf(loading), /carregando/i);
      assert.equal(
        allNodes(loading).some((node) => node.tag === "button"),
        false,
        "no retry while loading",
      );

      mock.timers.tick(9_999);
      assert.match(textOf(loading), /carregando/i, "still loading just before ten seconds");

      mock.timers.tick(1);
      const text = textOf(loading);
      assert.match(text, /não carregou|falha/i);
      buttonByText(loading, "tentar de novo").dispatch("click");
      assert.equal(retried, 1);
    } finally {
      mock.timers.reset();
    }
  });

  it("FIDELITY.md lists every design board", () => {
    const readme = readFileSync(DESIGN_README_URL, "utf8");
    const boards = [];
    for (const line of readme.split("\n")) {
      if (!line.startsWith("|")) continue;
      const cells = line
        .split("|")
        .slice(1, -1)
        .map((cell) => cell.trim());
      const name = cells[0] ?? "";
      if (name.length === 0 || name === "Tela" || /^-+$/.test(name)) continue;
      for (const board of name.split(",").map((entry) => entry.trim())) {
        if (board.length > 0) boards.push(board);
      }
    }
    assert.ok(boards.length >= 15, "the design README names the boards");

    const fidelity = readFileSync(FIDELITY_URL, "utf8");
    for (const board of boards) {
      assert.ok(fidelity.includes(board), `FIDELITY.md covers the '${board}' board`);
    }
  });
});
