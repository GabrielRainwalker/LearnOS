/**
 * S-257 — shared controls and pt-BR formatters from `web/public/ui.js`, plus
 * the upgraded discipline filter. The tests drive the builders with a tiny
 * fake DOM so no browser is needed.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

interface FakeEvent {
  type?: string;
  key?: string;
  target?: FakeNode;
  defaultPrevented: boolean;
  preventDefault(): void;
}

type Listener = (event: FakeEvent) => void;

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  id: string;
  type: string;
  value: string;
  hidden: boolean;
  tabIndex: number;
  attrs: Record<string, string>;
  children: FakeNode[];
  parentNode: FakeNode | null;
  ownerDocument: FakeDocument;
  listeners: Map<string, Listener[]>;
  append(...nodes: FakeNode[]): void;
  replaceChildren(...nodes: FakeNode[]): void;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
  removeAttribute(name: string): void;
  addEventListener(type: string, listener: Listener): void;
  removeEventListener(type: string, listener: Listener): void;
  dispatchEvent(event: FakeEvent): boolean;
  focus(): void;
  blur(): void;
  contains(other: FakeNode | null): boolean;
}

interface FakeDocument {
  activeElement: FakeNode | null;
  createElement(tag: string): FakeNode;
  addEventListener(type: string, listener: Listener): void;
  removeEventListener(type: string, listener: Listener): void;
  dispatchEvent(event: FakeEvent): boolean;
}

interface ChoiceChipsOptions {
  items: { value: string; label: string; count?: number }[];
  value?: string;
  ariaLabel?: string;
  onChange?: (value: string) => void;
  className?: string;
}

interface ChoiceChipsController {
  element: FakeNode;
  setValue(value: string): void;
  value(): string;
}

interface ListboxItem {
  value: string;
  label: string;
  detail?: string;
  group?: string;
}

interface ListboxOptions {
  label: string;
  items: ListboxItem[];
  value?: string;
  onChange?: (value: string) => void;
  className?: string;
  id?: string;
}

interface ListboxController {
  element: FakeNode;
  setValue(value: string): void;
  value(): string;
  open(): void;
  close(): void;
}

interface OverflowItem {
  label: string;
  onClick: () => void;
  danger?: boolean;
}

interface UiModule {
  button(
    doc: FakeDocument,
    options: { label: string; kind?: string; className?: string; onClick?: () => void },
  ): FakeNode;
  choiceChips(doc: FakeDocument, options: ChoiceChipsOptions): ChoiceChipsController;
  listbox(doc: FakeDocument, options: ListboxOptions): ListboxController;
  statusChip(doc: FakeDocument, options: { label: string; tone: string }): FakeNode;
  overflowMenu(doc: FakeDocument, options: { label?: string; items: OverflowItem[] }): FakeNode;
  actionRow(
    doc: FakeDocument,
    options: { title: string; meta?: string; value?: string; actions: FakeNode[] },
  ): FakeNode;
  formatBytes(n: number): string;
  formatRelativeDay(iso: string | Date, now: string | Date, timeZone?: string): string;
  formatTime(iso: string | Date, timeZone?: string): string;
  plural(n: number, singular: string, pluralForm: string): string;
}

interface DisciplineFilterModule {
  selectedDiscipline(hash: string): string | null;
  disciplineHash(hash: string, discipline: string | null): string;
  disciplineFilter(
    doc: FakeDocument,
    disciplines: string[],
    selected: string | null,
    onChange: (discipline: string | null) => void,
  ): FakeNode;
}

const UI_URL = new URL("../../web/public/ui.js", import.meta.url).href;
const FILTER_URL = new URL("../../web/public/discipline-filter.js", import.meta.url).href;
const CSS_URL = new URL("../../web/public/components.css", import.meta.url);

function createFakeDocument(): FakeDocument {
  const docListeners = new Map<string, Listener[]>();
  const document: FakeDocument = {
    activeElement: null,
    createElement(tag: string): FakeNode {
      return createNode(document, tag);
    },
    addEventListener(type: string, listener: Listener): void {
      const list = docListeners.get(type) ?? [];
      list.push(listener);
      docListeners.set(type, list);
    },
    removeEventListener(type: string, listener: Listener): void {
      const list = docListeners.get(type);
      if (list === undefined) return;
      docListeners.set(
        type,
        list.filter((entry) => entry !== listener),
      );
    },
    dispatchEvent(event: FakeEvent): boolean {
      for (const listener of [...(docListeners.get(event.type ?? "") ?? [])]) listener(event);
      return true;
    },
  };
  return document;
}

function createNode(document: FakeDocument, tag: string): FakeNode {
  const node: FakeNode = {
    tag,
    className: "",
    textContent: "",
    id: "",
    type: "",
    value: "",
    hidden: false,
    tabIndex: 0,
    attrs: {},
    children: [],
    parentNode: null,
    ownerDocument: document,
    listeners: new Map(),
    append(...nodes: FakeNode[]): void {
      for (const child of nodes) {
        child.parentNode = this;
        this.children.push(child);
      }
    },
    replaceChildren(...nodes: FakeNode[]): void {
      for (const child of this.children) child.parentNode = null;
      this.children = [];
      this.append(...nodes);
    },
    setAttribute(name: string, value: string): void {
      this.attrs[name] = String(value);
      if (name === "id") this.id = String(value);
      if (name === "type") this.type = String(value);
    },
    getAttribute(name: string): string | null {
      return this.attrs[name] ?? null;
    },
    hasAttribute(name: string): boolean {
      return Object.hasOwn(this.attrs, name);
    },
    removeAttribute(name: string): void {
      delete this.attrs[name];
    },
    addEventListener(type: string, listener: Listener): void {
      const list = this.listeners.get(type) ?? [];
      list.push(listener);
      this.listeners.set(type, list);
    },
    removeEventListener(type: string, listener: Listener): void {
      const list = this.listeners.get(type);
      if (list === undefined) return;
      this.listeners.set(
        type,
        list.filter((entry) => entry !== listener),
      );
    },
    dispatchEvent(event: FakeEvent): boolean {
      for (const listener of [...(this.listeners.get(event.type ?? "") ?? [])]) listener(event);
      return true;
    },
    focus(): void {
      this.ownerDocument.activeElement = this;
    },
    blur(): void {
      if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = null;
    },
    contains(other: FakeNode | null): boolean {
      let current = other;
      while (current !== null) {
        if (current === this) return true;
        current = current.parentNode;
      }
      return false;
    },
  };
  return node;
}

function dispatch(node: FakeNode, type: string, init: { key?: string; target?: FakeNode } = {}): FakeEvent {
  const event: FakeEvent = {
    type,
    target: init.target ?? node,
    defaultPrevented: false,
    preventDefault(): void {
      event.defaultPrevented = true;
    },
  };
  if (init.key !== undefined) event.key = init.key;
  node.dispatchEvent(event);
  return event;
}

function allNodes(root: FakeNode): FakeNode[] {
  return [root, ...root.children.flatMap(allNodes)];
}

function textOf(node: FakeNode): string {
  return [node.textContent, ...node.children.map(textOf)].join(" ");
}

function byClass(root: FakeNode, name: string): FakeNode[] {
  return allNodes(root).filter((node) => node.className.split(/\s+/).includes(name));
}

function byRole(root: FakeNode, role: string): FakeNode[] {
  return allNodes(root).filter((node) => node.getAttribute("role") === role);
}

function cssBlock(css: string, selector: string): string {
  const start = css.indexOf(selector);
  assert.notEqual(start, -1, `missing ${selector} in components.css`);
  const open = css.indexOf("{", start);
  const close = css.indexOf("}", open);
  assert.ok(open !== -1 && close !== -1, `unterminated ${selector} in components.css`);
  return css.slice(open + 1, close);
}

let cachedUi: Promise<UiModule> | null = null;
function loadUi(): Promise<UiModule> {
  if (cachedUi === null) cachedUi = import(UI_URL) as Promise<UiModule>;
  return cachedUi;
}

describe("S-257 — shared web controls", () => {
  it("choiceChips is a radiogroup, arrow keys move and Enter selects", async () => {
    const ui = await loadUi();
    const document = createFakeDocument();
    const changes: string[] = [];
    const controller = ui.choiceChips(document, {
      ariaLabel: "Disciplina",
      value: "todas",
      items: [
        { value: "todas", label: "Todas", count: 12 },
        { value: "fisica", label: "Física" },
        { value: "math", label: "Matemática" },
      ],
      onChange: (value) => changes.push(value),
    });

    assert.equal(controller.element.getAttribute("role"), "radiogroup");
    assert.equal(controller.element.getAttribute("aria-label"), "Disciplina");
    const chips = byRole(controller.element, "radio");
    assert.equal(chips.length, 3);
    assert.equal(chips[0]?.getAttribute("aria-checked"), "true");
    assert.equal(chips[1]?.getAttribute("aria-checked"), "false");
    assert.equal(chips[0]?.tabIndex, 0);
    assert.equal(chips[1]?.tabIndex, -1);
    assert.match(textOf(controller.element), /Todas/);
    assert.match(textOf(controller.element), /12/);

    chips[0]?.focus();
    dispatch(chips[0] as FakeNode, "keydown", { key: "ArrowRight" });
    assert.equal(document.activeElement, chips[1]);
    assert.equal(chips[1]?.tabIndex, 0);
    assert.equal(chips[1]?.getAttribute("aria-checked"), "false", "moving focus does not select yet");
    assert.deepEqual(changes, []);

    dispatch(chips[1] as FakeNode, "keydown", { key: "Enter" });
    assert.equal(controller.value(), "fisica");
    assert.deepEqual(changes, ["fisica"]);
    assert.equal(chips[1]?.getAttribute("aria-checked"), "true");
    assert.equal(chips[0]?.getAttribute("aria-checked"), "false");

    dispatch(chips[1] as FakeNode, "keydown", { key: "ArrowRight" });
    assert.equal(document.activeElement, chips[2]);
    dispatch(chips[2] as FakeNode, "keydown", { key: " " });
    assert.equal(controller.value(), "math");
    assert.deepEqual(changes, ["fisica", "math"]);

    controller.setValue("fisica");
    assert.equal(controller.value(), "fisica");
    assert.equal(chips[1]?.getAttribute("aria-checked"), "true");
  });

  it("listbox opens, filters by first letter, selects with Enter and closes on Escape", async () => {
    const ui = await loadUi();
    const document = createFakeDocument();
    const changes: string[] = [];
    const controller = ui.listbox(document, {
      label: "Disciplina",
      value: "fisica",
      items: [
        { value: "todas", label: "Todas" },
        { value: "fisica", label: "Física" },
        { value: "quimica", label: "Química" },
        { value: "historia", label: "História" },
      ],
      onChange: (value) => changes.push(value),
    });

    const trigger = byClass(controller.element, "listbox__button")[0];
    assert.ok(trigger !== undefined, "the listbox has a trigger button");
    assert.equal(trigger.getAttribute("aria-haspopup"), "listbox");
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
    assert.equal(trigger.textContent, "Física");
    const panel = byRole(controller.element, "listbox")[0];
    assert.ok(panel !== undefined, "the listbox list has role=listbox");
    assert.equal(panel.hidden, true);
    assert.equal(byRole(panel, "option").length, 4);

    dispatch(trigger, "click");
    assert.equal(panel.hidden, false);
    assert.equal(trigger.getAttribute("aria-expanded"), "true");

    dispatch(trigger, "keydown", { key: "q" });
    const options = byRole(panel, "option");
    const activeId = trigger.getAttribute("aria-activedescendant");
    assert.equal(activeId, options[2]?.id, "typing q moves the active option to Química");

    dispatch(trigger, "keydown", { key: "Enter" });
    assert.equal(controller.value(), "quimica");
    assert.deepEqual(changes, ["quimica"]);
    assert.equal(panel.hidden, true);
    assert.equal(document.activeElement, trigger);

    dispatch(trigger, "click");
    assert.equal(panel.hidden, false);
    dispatch(trigger, "keydown", { key: "Escape" });
    assert.equal(panel.hidden, true);
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
    assert.equal(document.activeElement, trigger);
  });

  it("listbox renders group headings and returns focus to its button", async () => {
    const ui = await loadUi();
    const document = createFakeDocument();
    const changes: string[] = [];
    const controller = ui.listbox(document, {
      label: "Conteúdo",
      value: "fisica",
      items: [
        { value: "fisica", label: "Física", group: "Exatas" },
        { value: "quimica", label: "Química", group: "Exatas" },
        { value: "historia", label: "História", group: "Humanas" },
        { value: "filosofia", label: "Filosofia", group: "Humanas" },
      ],
      onChange: (value) => changes.push(value),
    });

    const headings = byClass(controller.element, "listbox__group-title").map((node) => node.textContent);
    assert.deepEqual(headings, ["Exatas", "Humanas"]);
    const options = byRole(controller.element, "option");
    assert.equal(options.length, 4);
    assert.match(textOf(options[0] as FakeNode), /Física/);

    const trigger = byClass(controller.element, "listbox__button")[0];
    assert.ok(trigger !== undefined);
    controller.open();
    assert.equal(byRole(controller.element, "listbox")[0]?.hidden, false);
    dispatch(options[3] as FakeNode, "click");
    assert.equal(controller.value(), "filosofia");
    assert.deepEqual(changes, ["filosofia"]);
    assert.equal(document.activeElement, trigger);
  });

  it("statusChip carries its tone in a class and a non-colour marker", async () => {
    const ui = await loadUi();
    const document = createFakeDocument();
    const tones = ["ok", "warn", "error", "muted"];
    const markers = new Set<string>();
    for (const tone of tones) {
      const chip = ui.statusChip(document, { label: `estado ${tone}`, tone });
      assert.ok(chip.className.split(/\s+/).includes("status-chip"));
      assert.ok(chip.className.split(/\s+/).includes(`status-chip--${tone}`));
      assert.match(textOf(chip), new RegExp(`estado ${tone}`));
      const marker = byClass(chip, "status-chip__dot")[0];
      assert.ok(marker !== undefined, "the chip has a marker element");
      assert.equal(marker.getAttribute("aria-hidden"), "true");
      assert.ok(marker.textContent.length > 0, "the marker is more than colour alone");
      markers.add(marker.textContent);
    }
    assert.equal(markers.size, 4, "each tone has its own marker shape or icon");

    const css = readFileSync(CSS_URL, "utf8");
    for (const tone of tones) {
      assert.match(css, new RegExp(`\\.status-chip--${tone}\\b`), `components.css styles ${tone}`);
    }
  });

  it("overflowMenu opens a menu of buttons and Escape closes it", async () => {
    const ui = await loadUi();
    const document = createFakeDocument();
    let removed = 0;
    let renamed = 0;
    const menu = ui.overflowMenu(document, {
      items: [
        {
          label: "Renomear",
          onClick: () => {
            renamed += 1;
          },
        },
        {
          label: "Remover",
          danger: true,
          onClick: () => {
            removed += 1;
          },
        },
      ],
    });

    const trigger = byClass(menu, "overflow-menu__trigger")[0];
    assert.ok(trigger !== undefined, "the overflow menu has a trigger button");
    assert.equal(trigger.textContent, "⋯");
    assert.equal(trigger.getAttribute("aria-label"), "Mais ações");
    assert.equal(trigger.getAttribute("aria-haspopup"), "menu");
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
    const panel = byRole(menu, "menu")[0];
    assert.ok(panel !== undefined, "the menu has role=menu");
    assert.equal(panel.hidden, true);
    const items = byRole(panel, "menuitem");
    assert.deepEqual(
      items.map((item) => item.textContent),
      ["Renomear", "Remover"],
    );
    assert.ok(items[1]?.className.split(/\s+/).includes("overflow-menu__item--danger"));

    const css = readFileSync(CSS_URL, "utf8");
    const triggerCss = cssBlock(css, ".overflow-menu__trigger");
    for (const property of ["min-width", "min-height"]) {
      const match = new RegExp(`${property}\\s*:\\s*([0-9.]+)px`).exec(triggerCss);
      assert.ok(match !== null, `.overflow-menu__trigger declares ${property}`);
      assert.ok(Number(match[1]) >= 24, `.overflow-menu__trigger ${property} is at least 24px`);
    }

    dispatch(trigger, "click");
    assert.equal(panel.hidden, false);
    assert.equal(trigger.getAttribute("aria-expanded"), "true");

    dispatch(items[0] as FakeNode, "click");
    assert.equal(renamed, 1);
    assert.equal(removed, 0);
    assert.equal(panel.hidden, true);

    dispatch(trigger, "click");
    assert.equal(panel.hidden, false);
    const focused = document.activeElement ?? trigger;
    dispatch(focused, "keydown", { key: "Escape" });
    assert.equal(panel.hidden, true);
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
    assert.equal(document.activeElement, trigger, "Escape returns focus to the trigger");
  });

  it("actionRow keeps actions in their own right-aligned container", async () => {
    const ui = await loadUi();
    const document = createFakeDocument();
    const edit = ui.button(document, { label: "Editar" });
    const remove = ui.button(document, { label: "Remover", kind: "quiet" });
    const row = ui.actionRow(document, {
      title: "Backup de ontem",
      meta: "salvo automaticamente",
      value: "290 KB",
      actions: [edit, remove],
    });

    assert.ok(row.className.split(/\s+/).includes("action-row"));
    const textBox = byClass(row, "action-row__text")[0];
    const actions = byClass(row, "action-row__actions")[0];
    assert.ok(textBox !== undefined, "the row has a text container");
    assert.ok(actions !== undefined, "the row has an actions container");
    assert.equal(textBox.children.includes(edit), false);
    assert.equal(textBox.children.includes(remove), false);
    assert.deepEqual(actions.children, [edit, remove]);
    assert.match(textOf(textBox), /Backup de ontem/);
    assert.match(textOf(textBox), /salvo automaticamente/);
    assert.match(textOf(textBox), /290 KB/);

    const css = readFileSync(CSS_URL, "utf8");
    const actionsCss = cssBlock(css, ".action-row__actions");
    assert.match(actionsCss, /display:\s*flex/);
    assert.match(actionsCss, /justify-content:\s*flex-end/);
    const rowCss = cssBlock(css, ".action-row");
    assert.match(rowCss, /align-items:\s*center/);
    assert.match(rowCss, /display:\s*flex/);
    assert.match(
      css,
      /@media\s*\(max-width:\s*719px\)\s*\{[\s\S]*?\.action-row\s*\{[^}]*flex-wrap:\s*wrap/,
      "below 720px the actions wrap as a group",
    );
  });

  it("formatBytes uses KB and MB with a decimal comma", async () => {
    const ui = await loadUi();
    assert.equal(ui.formatBytes(290816), "284 KB");
    assert.equal(ui.formatBytes(1258291), "1,2 MB");
    assert.equal(ui.formatBytes(1024), "1 KB");
    assert.equal(ui.formatBytes(512), "512 B");
    assert.equal(ui.formatBytes(0), "0 B");
    assert.equal(/\.\d/.test(ui.formatBytes(1258291)), false, "no dot decimal");
  });

  it("formatRelativeDay says hoje, ontem, anteontem, then weekday and date", async () => {
    const ui = await loadUi();
    const now = "2026-12-21T12:00:00.000Z";
    assert.equal(ui.formatRelativeDay("2026-12-21T09:00:00.000Z", now, "UTC"), "hoje");
    assert.equal(ui.formatRelativeDay("2026-12-20T09:00:00.000Z", now, "UTC"), "ontem");
    assert.equal(ui.formatRelativeDay("2026-12-19T09:00:00.000Z", now, "UTC"), "anteontem");
    assert.equal(ui.formatRelativeDay("2026-12-15T09:00:00.000Z", now, "UTC"), "ter 15/12");
    assert.equal(ui.formatRelativeDay("2025-12-15T09:00:00.000Z", now, "UTC"), "15/12/2025");
    assert.equal(
      ui.formatRelativeDay("2026-12-20T23:00:00.000Z", "2026-12-21T01:00:00.000Z", "America/Sao_Paulo"),
      "hoje",
      "the calendar day is taken in the requested time zone",
    );
    assert.equal(ui.formatTime("2026-12-21T20:10:00.000Z", "UTC"), "20:10");
    assert.equal(ui.formatTime("2026-12-21T23:10:00.000Z", "America/Sao_Paulo"), "20:10");
  });

  it("plural picks the singular only for 1", async () => {
    const ui = await loadUi();
    assert.equal(ui.plural(1, "questão", "questões"), "1 questão");
    assert.equal(ui.plural(15, "questão", "questões"), "15 questões");
    assert.equal(ui.plural(0, "cartão", "cartões"), "0 cartões");
    assert.equal(ui.plural(-1, "cartão", "cartões"), "-1 cartões");
  });

  it("the discipline filter renders chips up to 7 disciplines and a listbox above", async () => {
    const filter = (await import(FILTER_URL)) as DisciplineFilterModule;
    const document = createFakeDocument();

    assert.equal(filter.selectedDiscipline("#/biblioteca?d=F%C3%ADsica"), "Física");
    assert.equal(filter.selectedDiscipline("#/biblioteca"), null);
    assert.equal(filter.disciplineHash("#/biblioteca", null), "#/biblioteca");

    const seven = ["Biologia", "Física", "Química", "História", "Geografia", "Matemática", "Filosofia"];
    const chipChanges: (string | null)[] = [];
    const chipsElement = filter.disciplineFilter(document, seven, "Química", (value) => chipChanges.push(value));
    assert.ok(chipsElement.className.split(/\s+/).includes("discipline-filter"));
    assert.equal(
      allNodes(chipsElement).some((node) => node.tag === "select"),
      false,
    );
    const chips = byRole(chipsElement, "radio");
    assert.equal(chips.length, 8, "the seven disciplines plus Todas are chips");
    assert.equal(chipsElement.getAttribute("role"), null);
    assert.match(textOf(chipsElement), /Disciplina/);
    const selectedChip = chips.find((chip) => textOf(chip).trim() === "Química");
    assert.equal(selectedChip?.getAttribute("aria-checked"), "true");
    const biology = chips.find((chip) => textOf(chip).trim() === "Biologia");
    assert.ok(biology !== undefined);
    dispatch(biology, "click");
    assert.deepEqual(chipChanges, ["Biologia"]);

    const eight = [...seven, "Sociologia"];
    const listChanges: (string | null)[] = [];
    const listboxElement = filter.disciplineFilter(document, eight, "Química", (value) => listChanges.push(value));
    assert.equal(
      allNodes(listboxElement).some((node) => node.tag === "select"),
      false,
    );
    assert.equal(byRole(listboxElement, "radiogroup").length, 0);
    assert.equal(byClass(listboxElement, "listbox").length, 1);
    const trigger = byClass(listboxElement, "listbox__button")[0];
    assert.ok(trigger !== undefined);
    assert.equal(trigger.textContent, "Química");
    dispatch(trigger, "click");
    const options = byRole(listboxElement, "option");
    assert.equal(options.length, 9, "Todas plus the eight disciplines");
    const sociology = options.find((option) => textOf(option).includes("Sociologia"));
    assert.ok(sociology !== undefined);
    dispatch(sociology, "click");
    assert.deepEqual(listChanges, ["Sociologia"]);
    assert.equal(trigger.textContent, "Sociologia");
  });
});
