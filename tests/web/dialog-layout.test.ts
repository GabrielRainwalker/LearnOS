/**
 * S-194 — dialogs float over the page instead of becoming a grid item.
 *
 * `#ui-dialogs` used to be appended to `<body>`, the three-column grid, so it
 * landed in row 2 column 1 and stretched row 2 to the height of a 23-chapter
 * list. These tests pin the CSS contract and drive the modal with a fake
 * document: focus starts in the dialog, Tab stays inside, Esc cancels, and a
 * chapter outline answers only the checked ids.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const APP_CSS = new URL("../../web/public/app.css", import.meta.url);
const COMPONENTS_CSS = new URL("../../web/public/components.css", import.meta.url);
const DIALOG_URL = new URL("../../web/public/ui-dialog.js", import.meta.url).href;
const UI_URL = new URL("../../web/public/ui.js", import.meta.url).href;

interface FakeEvent {
  key?: string;
  shiftKey?: boolean;
  preventDefault?: () => void;
}

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  value: string;
  type: string;
  checked: boolean;
  disabled: boolean;
  placeholder: string;
  attrs: Record<string, string>;
  children: FakeNode[];
  listeners: Record<string, ((event?: FakeEvent) => void)[]>;
  append(...nodes: FakeNode[]): void;
  replaceChildren(...nodes: FakeNode[]): void;
  setAttribute(name: string, value: string): void;
  addEventListener(type: string, listener: (event?: FakeEvent) => void): void;
  dispatch(type: string, event?: FakeEvent): void;
  focus(): void;
}

interface FakeDocument {
  activeElement: FakeNode | null;
  createElement(tag: string): FakeNode;
  addEventListener(type: string, listener: (event?: FakeEvent) => void): void;
  dispatch(type: string, event?: FakeEvent): void;
}

interface Chapter {
  ord: number;
  title: string;
  startPage: number;
  endPage: number;
}

interface Choice {
  id: string;
  label: string;
  title: string;
  checked: boolean;
}

interface UiModule {
  button(doc: FakeDocument, options: Record<string, unknown>): FakeNode;
  input(doc: FakeDocument, options?: Record<string, unknown>): FakeNode;
  textarea(doc: FakeDocument, options?: Record<string, unknown>): FakeNode;
  card(doc: FakeDocument, options?: Record<string, unknown>): FakeNode;
}

interface DialogQueue {
  enqueue(request: Record<string, unknown>): boolean;
  pending(): { id: string }[];
  close(): void;
}

interface UiDialogModule {
  isDialogRequest(request: unknown): boolean;
  chapterChoiceList(chapters: Chapter[]): Choice[];
  isFrontOrBackMatter(title: string): boolean;
  createDialogQueue(options: {
    document: FakeDocument;
    ui: UiModule;
    respond: (id: string, payload: Record<string, unknown>) => void;
    container: FakeNode;
  }): DialogQueue;
}

function fakeDocument(): FakeDocument {
  let active: FakeNode | null = null;
  const listeners: Record<string, ((event?: FakeEvent) => void)[]> = {};
  const create = (tag: string): FakeNode => {
    const node: FakeNode = {
      tag,
      className: "",
      textContent: "",
      value: "",
      type: "",
      checked: false,
      disabled: false,
      placeholder: "",
      attrs: {},
      children: [],
      listeners: {},
      append(...nodes: FakeNode[]): void {
        node.children.push(...nodes);
      },
      replaceChildren(...nodes: FakeNode[]): void {
        node.children = nodes;
      },
      setAttribute(name: string, value: string): void {
        node.attrs[name] = value;
      },
      addEventListener(type: string, listener: (event?: FakeEvent) => void): void {
        node.listeners[type] = [...(node.listeners[type] ?? []), listener];
      },
      dispatch(type: string, event?: FakeEvent): void {
        for (const listener of node.listeners[type] ?? []) listener(event);
      },
      focus(): void {
        active = node;
      },
    };
    return node;
  };
  return {
    get activeElement(): FakeNode | null {
      return active;
    },
    createElement: create,
    addEventListener(type: string, listener: (event?: FakeEvent) => void): void {
      listeners[type] = [...(listeners[type] ?? []), listener];
    },
    dispatch(type: string, event?: FakeEvent): void {
      for (const listener of listeners[type] ?? []) listener(event);
    },
  };
}

function allNodes(node: FakeNode): FakeNode[] {
  return [node, ...node.children.flatMap(allNodes)];
}

function classesOf(node: FakeNode): string[] {
  return node.className.split(/\s+/).filter((entry) => entry.length > 0);
}

function byClass(root: FakeNode, className: string): FakeNode[] {
  return allNodes(root).filter((node) => classesOf(node).includes(className));
}

function buttonByText(root: FakeNode, text: string): FakeNode {
  const found = allNodes(root).find((node) => node.tag === "button" && node.textContent === text);
  assert.ok(found !== undefined, `missing button '${text}'`);
  return found;
}

function textOf(node: FakeNode): string {
  return [node.textContent, ...node.children.map(textOf)].join(" ");
}

function cssBlock(source: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, "u").exec(source)?.[1] ?? "";
}

/** The 23-entry outline of "An Introduction to Mechanics". */
const CHAPTERS: Chapter[] = [
  { ord: 1, title: "CONTENTS", startPage: 1, endPage: 8 },
  { ord: 2, title: "PREFACE", startPage: 9, endPage: 12 },
  { ord: 3, title: "TO THE TEACHER", startPage: 13, endPage: 14 },
  { ord: 4, title: "LIST OF EXAMPLES", startPage: 15, endPage: 18 },
  { ord: 5, title: "1 · Statics", startPage: 19, endPage: 42 },
  { ord: 6, title: "2 · Kinematics", startPage: 43, endPage: 70 },
  { ord: 7, title: "3 · Newton's Laws", startPage: 71, endPage: 102 },
  { ord: 8, title: "4 · Momentum", startPage: 103, endPage: 130 },
  { ord: 9, title: "5 · Work and Energy", startPage: 131, endPage: 162 },
  { ord: 10, title: "6 · Rigid Bodies", startPage: 163, endPage: 198 },
  { ord: 11, title: "7 · Oscillations", startPage: 199, endPage: 228 },
  { ord: 12, title: "8 · Waves", startPage: 229, endPage: 260 },
  { ord: 13, title: "9 · Gravitation", startPage: 261, endPage: 288 },
  { ord: 14, title: "10 · Fluids", startPage: 289, endPage: 318 },
  { ord: 15, title: "11 · Thermodynamics", startPage: 319, endPage: 350 },
  { ord: 16, title: "12 · Kinetic Theory", startPage: 351, endPage: 380 },
  { ord: 17, title: "13 · Relativity", startPage: 381, endPage: 410 },
  { ord: 18, title: "14 · Quantum Physics", startPage: 411, endPage: 440 },
  { ord: 19, title: "HINTS TO SELECTED PROBLEMS", startPage: 441, endPage: 452 },
  { ord: 20, title: "MISCELLANEOUS PROBLEMS", startPage: 453, endPage: 470 },
  { ord: 21, title: "GREEK ALPHABET", startPage: 471, endPage: 471 },
  { ord: 22, title: "SI PREFIXES", startPage: 472, endPage: 472 },
  { ord: 23, title: "INDEX", startPage: 473, endPage: 480 },
];

async function loadModules(): Promise<{ ui: UiModule; dialogs: UiDialogModule }> {
  const [ui, dialogs] = await Promise.all([import(UI_URL), import(DIALOG_URL)]);
  return { ui: ui as UiModule, dialogs: dialogs as UiDialogModule };
}

function openPage(ui: UiModule, dialogs: UiDialogModule) {
  const doc = fakeDocument();
  const container = fakeNodeContainer();
  const responses: { id: string; payload: Record<string, unknown> }[] = [];
  const queue = dialogs.createDialogQueue({
    document: doc,
    ui,
    container,
    respond: (id, payload) => {
      responses.push({ id, payload });
    },
  });
  return { doc, container, queue, responses };
}

function fakeNodeContainer(): FakeNode {
  const doc = fakeDocument();
  return doc.createElement("section");
}

describe("S-194 — dialog layout", () => {
  it("the dialog host is fixed and outside the grid rows", () => {
    const app = readFileSync(APP_CSS, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const host = cssBlock(app, "#ui-dialogs");
    assert.match(host, /position:\s*fixed/, "#ui-dialogs leaves the grid flow");
    assert.match(host, /inset:\s*0/, "the host covers the viewport");
    assert.match(host, /z-index:\s*\d+/, "the host floats above the page");
    assert.match(host, /display:\s*none/, "an empty host is invisible");
    assert.doesNotMatch(host, /grid-column|grid-row|grid-area/, "no grid placement is needed");
    assert.doesNotMatch(host, /position:\s*static|position:\s*relative/, "fixed positioning is not overridden");

    const body = cssBlock(app, "body");
    assert.doesNotMatch(body, /ui-dialogs/, "the body grid never places the dialog host in a column");
    assert.match(body, /grid-template-columns/, "the three-column body grid is still there");
  });

  it("dialog styles exist for backdrop, card and sticky actions", () => {
    const css = readFileSync(COMPONENTS_CSS, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const backdrop = cssBlock(css, ".ui-dialog-backdrop");
    assert.match(backdrop, /position:\s*fixed/);
    assert.match(backdrop, /background:\s*rgba\(0,\s*0,\s*0,\s*\.?0?\.35\)/);
    assert.match(backdrop, /align-items:\s*center/);
    assert.match(backdrop, /justify-content:\s*center/);

    const card = cssBlock(css, ".ui-dialog");
    assert.match(card, /width:\s*min\(560px,\s*92vw\)/);
    assert.match(card, /max-height:\s*80vh/);
    assert.match(card, /border-radius:\s*14px/);
    assert.match(card, /padding:\s*22px/);

    const body = cssBlock(css, ".ui-dialog__body");
    assert.match(body, /overflow-y:\s*auto/, "a long chapter list scrolls inside the card");

    const actions = cssBlock(css, ".ui-dialog__actions");
    assert.match(actions, /position:\s*sticky/, "the actions row stays visible");
    assert.match(actions, /bottom:\s*0/);
  });

  it("Esc answers cancel and focus stays inside the dialog", async () => {
    const { ui, dialogs } = await loadModules();
    const page = openPage(ui, dialogs);
    page.queue.enqueue({
      type: "extension_ui_request",
      id: "ui-focus",
      method: "confirm",
      title: "Salvar os capítulos desta fonte?",
      message: "1 · Introdução · 1-12",
    });

    const modal = byClass(page.container, "ui-dialog")[0];
    assert.ok(modal !== undefined);
    assert.equal(page.doc.activeElement?.tag, "button", "focus moves to the first control");
    assert.equal(page.doc.activeElement?.textContent, "Confirmar");

    let prevented = 0;
    const tab = (shiftKey = false) => {
      page.doc.dispatch("keydown", {
        key: "Tab",
        shiftKey,
        preventDefault: () => {
          prevented++;
        },
      });
    };

    tab();
    assert.equal(page.doc.activeElement?.textContent, "Cancelar", "Tab moves to the next control");
    tab();
    assert.equal(page.doc.activeElement?.textContent, "Confirmar", "Tab wraps inside the dialog");
    assert.ok(
      page.doc.activeElement !== null && allNodes(modal).includes(page.doc.activeElement),
      "focus never leaves the dialog",
    );
    tab(true);
    assert.equal(page.doc.activeElement?.textContent, "Cancelar", "Shift+Tab wraps backwards");
    assert.equal(prevented, 3, "the browser's own tab order is replaced");

    page.doc.dispatch("keydown", { key: "Escape" });
    assert.deepEqual(page.responses, [{ id: "ui-focus", payload: { cancelled: true } }]);
    assert.equal(page.container.children.length, 0, "Esc closes the modal");
  });

  it("the chapter dialog starts front and back matter unchecked and returns only checked ids", async () => {
    const { ui, dialogs } = await loadModules();
    assert.equal(dialogs.isFrontOrBackMatter("CONTENTS"), true);
    assert.equal(dialogs.isFrontOrBackMatter("TO THE TEACHER"), true);
    assert.equal(dialogs.isFrontOrBackMatter("INDEX"), true);
    assert.equal(dialogs.isFrontOrBackMatter("SI PREFIXES"), true);
    assert.equal(dialogs.isFrontOrBackMatter("HINTS TO SELECTED PROBLEMS"), true);
    assert.equal(dialogs.isFrontOrBackMatter("MISCELLANEOUS PROBLEMS"), true);
    assert.equal(dialogs.isFrontOrBackMatter("1 · Statics"), false);

    const choices = dialogs.chapterChoiceList(CHAPTERS);
    assert.equal(choices.length, 23, "every outline entry is listed");

    const unchecked = choices.filter((choice) => !choice.checked).map((choice) => choice.title);
    assert.deepEqual(unchecked, [
      "CONTENTS",
      "PREFACE",
      "TO THE TEACHER",
      "LIST OF EXAMPLES",
      "HINTS TO SELECTED PROBLEMS",
      "MISCELLANEOUS PROBLEMS",
      "GREEK ALPHABET",
      "SI PREFIXES",
      "INDEX",
    ]);
    const checked = choices.filter((choice) => choice.checked).map((choice) => choice.title);
    assert.equal(checked.length, 14, "chapters 1–14 are checked");
    assert.deepEqual(
      checked,
      CHAPTERS.slice(4, 18).map((chapter) => chapter.title),
    );

    const page = openPage(ui, dialogs);
    page.queue.enqueue({
      type: "extension_ui_request",
      id: "ui-chapters",
      method: "select",
      title: "Salvar os capítulos desta fonte?",
      message: "23 capítulos propostos",
      options: choices,
    });

    const modal = byClass(page.container, "ui-dialog")[0];
    assert.ok(modal !== undefined);
    const boxes = byClass(modal, "ui-dialog__checkbox");
    assert.equal(boxes.length, 23, "one checkbox per entry");
    assert.equal(boxes.filter((box) => box.checked).length, 14);
    assert.doesNotMatch(textOf(byClass(modal, "ui-dialog__choices")[0] ?? modal), /^1 · CONTENTS · p\./u);

    buttonByText(modal, "Confirmar").dispatch("click");
    assert.deepEqual(page.responses, [
      { id: "ui-chapters", payload: { value: "5,6,7,8,9,10,11,12,13,14,15,16,17,18" } },
    ]);
  });
});
