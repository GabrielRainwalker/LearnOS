/**
 * S-262 — Revisões V3.8: the aligned review row, the discipline chips and the
 * Lembretes controls that survive a standards DOM.
 */
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { parseHTML } from "linkedom";

interface DomNode {
  tagName?: string;
  localName?: string;
  id?: string;
  className?: string;
  textContent: string | null;
  href?: string;
  hidden?: boolean;
  children: DomCollection;
  classList?: { contains(token: string): boolean };
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  querySelector(selector: string): DomNode | null;
  querySelectorAll(selector: string): DomCollection;
  dispatchEvent(event: unknown): boolean;
}

interface DomCollection extends Iterable<DomNode> {
  readonly length: number;
  [index: number]: DomNode;
}

interface DomDocument {
  defaultView?: DomWindow;
  createElement(tag: string): DomNode;
}

interface DomWindow {
  document?: DomDocument;
  localStorage?: unknown;
  Event: new (type: string) => unknown;
}

interface RevisoesModule {
  renderReviews(view: unknown, body: DomNode, onCommand: (command: string) => void): void;
}

interface DueEntry {
  targetId: string;
  question: string;
  statement: string;
  dueAt: string;
  retrievals: number;
  discipline: string | null;
  disciplineText: string | null;
  concurso: { profileId: string; name: string } | null;
  actions: { label: string; command: string }[];
  materialId: string | null;
  materialTitle: string;
  chapter: string | null;
  chapterOrd: number | null;
  chapterTitle: string | null;
  resumeSessionId: string | null;
  dueLabel: string;
  demo: boolean;
}

const REVISOES_URL = new URL("../../web/public/areas/revisoes.js", import.meta.url).href;
const PAGE_HREF = "http://127.0.0.1:9/?t=revisoes-v38";

let revisoes: RevisoesModule;
const patchedPrototypes = new WeakSet<object>();

function htmlCollection(nodes: DomNode[]): DomCollection {
  const target = {
    length: nodes.length,
    item(index: number): DomNode | null {
      return nodes[index] ?? null;
    },
    namedItem(): null {
      return null;
    },
    [Symbol.iterator](): Iterator<DomNode> {
      return nodes[Symbol.iterator]();
    },
  };
  return new Proxy(target, {
    get(object, property, receiver) {
      if (typeof property === "string" && /^\d+$/u.test(property)) return nodes[Number(property)];
      return Reflect.get(object, property, receiver) as unknown;
    },
  }) as unknown as DomCollection;
}

/**
 * linkedom's `children` is a NodeList (an Array subclass), while a browser's is
 * an HTMLCollection. Wrap it the browser way so the S-255 bug reproduces here.
 */
function installStandardChildren(document: DomDocument): void {
  let prototype: object | null = Object.getPrototypeOf(document.createElement("div")) as object | null;
  let descriptor: PropertyDescriptor | undefined;
  while (prototype !== null && descriptor === undefined) {
    descriptor = Object.getOwnPropertyDescriptor(prototype, "children");
    if (descriptor === undefined) prototype = Object.getPrototypeOf(prototype) as object | null;
  }
  if (prototype === null || descriptor?.get === undefined || patchedPrototypes.has(prototype)) return;
  patchedPrototypes.add(prototype);
  const original = descriptor.get;
  Object.defineProperty(prototype, "children", {
    configurable: true,
    enumerable: descriptor.enumerable === true,
    get(this: DomNode): DomCollection {
      return htmlCollection(Array.from(original.call(this) as Iterable<DomNode>));
    },
  });
}

interface StandardsDom {
  document: DomDocument;
  window: DomWindow;
  location: { href: string; hash: string };
}

function createStandardsDom(hash = "#/revisoes"): StandardsDom {
  const parsed = parseHTML("<!doctype html><html><body></body></html>") as unknown as {
    document: DomDocument;
    window: DomWindow;
  };
  const document = parsed.document;
  installStandardChildren(document);
  const location = { href: PAGE_HREF, hash };
  const storage = new Map<string, string>();
  const window = parsed.window;
  Object.defineProperty(window, "location", { value: location, configurable: true, writable: true });
  Object.defineProperty(window, "localStorage", {
    value: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, String(value)),
      removeItem: (key: string) => storage.delete(key),
    },
    configurable: true,
    writable: true,
  });
  const globals = globalThis as unknown as Record<string, unknown>;
  globals.window = window;
  globals.document = document;
  globals.location = location;
  globals.localStorage = window.localStorage;
  return { document, window, location };
}

before(async () => {
  createStandardsDom();
  revisoes = (await import(REVISOES_URL)) as RevisoesModule;
});

function tagOf(node: DomNode): string {
  return String(node.tagName ?? node.localName ?? "").toLowerCase();
}

function allNodes(root: DomNode): DomNode[] {
  return [root, ...Array.from(root.children ?? []).flatMap(allNodes)];
}

function byClass(root: DomNode, className: string): DomNode[] {
  return allNodes(root).filter((node) => {
    if (node.classList !== undefined) return node.classList.contains(className);
    return String(node.className ?? "")
      .split(/\s+/u)
      .includes(className);
  });
}

function byId(root: DomNode, id: string): DomNode | null {
  return allNodes(root).find((node) => node.id === id) ?? null;
}

function textOf(root: DomNode): string {
  return root.textContent ?? "";
}

function dueEntry(overrides: Partial<DueEntry> = {}): DueEntry {
  return {
    targetId: "callister-cap2-aplicar",
    question: "Aplique os conceitos do capítulo 2.",
    statement: "Aplicar os conceitos do capítulo 2: 5. Difusão",
    dueAt: "2026-12-10T12:00:00.000Z",
    retrievals: 0,
    discipline: "Callister caps 4-5",
    disciplineText: "Callister caps 4-5",
    concurso: null,
    actions: [],
    materialId: "callister",
    materialTitle: "Callister caps 4-5",
    chapter: "Cap. 2 · Difusão",
    chapterOrd: 2,
    chapterTitle: "Difusão",
    resumeSessionId: null,
    dueLabel: "atrasada 11 dias",
    demo: false,
    ...overrides,
  };
}

function makeView(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    area: "reviews",
    due: [
      dueEntry(),
      dueEntry({
        targetId: "callister-cap4-reconhecer",
        statement: "Reconhecer as imperfeições nos sólidos.",
        dueAt: "2026-12-21T12:00:00.000Z",
        dueLabel: "vence hoje",
        chapter: "Cap. 4 · Imperfeições nos Sólidos",
        chapterOrd: 4,
        chapterTitle: "Imperfeições nos Sólidos",
      }),
      dueEntry({
        targetId: "halliday-cap2-reconhecer",
        statement: "Reconhecer as leis de Newton.",
        dueAt: "2026-12-18T12:00:00.000Z",
        dueLabel: "vence qui 18/12",
        discipline: "Física Básica",
        disciplineText: "Física Básica",
        materialId: "fisica",
        materialTitle: "Física Básica",
        chapter: "Cap. 2 · Leis de Newton",
        chapterTitle: "Leis de Newton",
      }),
    ],
    routine: null,
    disciplines: ["Callister caps 4-5", "Física Básica"],
    now: "2026-12-21T12:00:00.000Z",
    timeZone: "UTC",
    nextDueAt: null,
    actions: [],
    reminders: {
      path: "learning-os.ics",
      settings: { icsAuto: false },
      status: "reescrita automática: desligada",
    },
    ...overrides,
  };
}

function render(
  view: Record<string, unknown> = makeView(),
  hash = "#/revisoes",
): { dom: StandardsDom; body: DomNode; commands: string[] } {
  const dom = createStandardsDom(hash);
  const body = dom.document.createElement("div");
  const commands: string[] = [];
  revisoes.renderReviews(view, body, (command: string) => commands.push(command));
  return { dom, body, commands };
}

describe("S-262 — Revisões V3.8", () => {
  it("Lembretes keeps its switches and buttons as elements in a standards DOM", () => {
    const { body } = render();
    const section = byId(body, "revisoes-lembretes");
    assert.ok(section !== null, "the Lembretes section renders");
    const switches = allNodes(section).filter((node) => node.getAttribute("role") === "switch");
    assert.ok(switches.length >= 1, "the automatic rewrite switch stays an input, not text");
    const buttons = allNodes(section).filter((node) => tagOf(node) === "button");
    const labels = buttons.map((node) => textOf(node).trim());
    assert.ok(labels.includes("Baixar calendário (.ics)"), "the download button stays a button");
    assert.ok(labels.includes("Ver estado dos lembretes"), "the status button stays a button");

    const pageSwitches = allNodes(body).filter((node) => node.getAttribute("role") === "switch");
    const concursosLabel = allNodes(body).find(
      (node) => tagOf(node) === "label" && textOf(node).includes("Incluir revisões de concursos"),
    );
    assert.ok(concursosLabel !== undefined, "the concursos switch has its label");
    const concursosSwitch = allNodes(concursosLabel).find((node) => node.getAttribute("role") === "switch");
    assert.ok(concursosSwitch !== undefined);
    assert.equal(pageSwitches[0], concursosSwitch, "the concursos switch remains the first role=switch");
  });

  it("the calendar file line appears at most once in Revisões", () => {
    const { body } = render(
      makeView({
        reminders: { path: "learning-os.ics", settings: { icsAuto: false } },
      }),
    );
    const matches = textOf(body).match(/arquivo do calendário: learning-os\.ics/gu) ?? [];
    assert.equal(matches.length, 1, "the calendar file line appears once even without a status string");
    const section = byId(body, "revisoes-lembretes");
    assert.ok(section !== null);
    assert.ok(
      allNodes(section).some((node) => tagOf(node) === "button" && textOf(node).trim() === "Baixar calendário (.ics)"),
      "deduping never removes the controls",
    );
  });

  it("a due review row has a kicker, the statement, the material meta and Revisar in one action row", () => {
    const { body } = render();
    const rows = byClass(body, "action-row");
    assert.equal(rows.length, 3, "one actionRow per due review");
    const row = rows.find((candidate) => textOf(candidate).includes("Aplicar os conceitos do capítulo 2: 5. Difusão"));
    assert.ok(row !== undefined, "the due review renders in an action row");

    const textBox = byClass(row, "action-row__text")[0];
    assert.ok(textBox !== undefined, "the action row has its text column");
    const kicker = byClass(row, "reviews-kicker")[0];
    assert.ok(kicker !== undefined, "the row has a kicker");
    assert.equal(textOf(kicker).trim(), "Atrasada · 11 dias");
    assert.ok(kicker.classList?.contains("overdue") === true, "the overdue kicker carries the overdue tone");
    assert.equal(Array.from(textBox.children)[0], kicker, "the kicker is the first line");

    const title = byClass(row, "action-row__title")[0];
    assert.ok(title !== undefined, "the statement is the action row title");
    assert.equal(textOf(title).trim(), "Aplicar os conceitos do capítulo 2: 5. Difusão");

    const meta = byClass(row, "action-row__meta")[0];
    assert.ok(meta !== undefined, "the material meta is its own line");
    assert.match(textOf(meta), /Callister caps 4-5/u);
    assert.match(textOf(meta), /Cap\. 2/u);

    const actions = byClass(row, "action-row__actions")[0];
    assert.ok(actions !== undefined, "the action sits in the right-aligned actions box");
    const review = allNodes(actions).find((node) => tagOf(node) === "button" && textOf(node).trim() === "Revisar");
    assert.ok(review !== undefined, "Revisar is in the same action row");
    assert.ok(review.classList?.contains("btn--primary") === true, "Revisar is the primary action");
  });

  it("the kicker separates the due label from the material name", () => {
    const { body } = render();
    const rows = byClass(body, "action-row");
    for (const row of rows) {
      const kicker = byClass(row, "reviews-kicker")[0];
      const meta = byClass(row, "action-row__meta")[0];
      assert.ok(kicker !== undefined && meta !== undefined);
      assert.notEqual(kicker, meta, "the kicker and the material meta are distinct elements");
      assert.equal(textOf(kicker).includes("Callister caps 4-5"), false);
      assert.equal(textOf(meta).includes("Atrasada"), false);
      assert.equal(textOf(meta).includes("Vence"), false);
    }
    const kickers = byClass(body, "reviews-kicker").map((node) => textOf(node).trim());
    assert.deepEqual(kickers, ["Atrasada · 11 dias", "Vence hoje", "Vence qui 18/12"]);
  });

  it("the group count uses plural forms", () => {
    const { body } = render();
    const groups = byClass(body, "reviews-group");
    const callister = groups.find((group) => textOf(group).includes("Callister caps 4-5"));
    assert.ok(callister !== undefined);
    assert.match(textOf(callister), /2 revisões/u);
    const fisica = groups.find((group) => textOf(group).includes("Física Básica"));
    assert.ok(fisica !== undefined);
    assert.match(textOf(fisica), /1 revisão/u);
    assert.doesNotMatch(textOf(body), /\(ões\)/u);
  });

  it("the discipline filter is a chip group, not a select", () => {
    const { dom, body } = render();
    assert.equal(allNodes(body).filter((node) => tagOf(node) === "select").length, 0, "no native select");
    const group = allNodes(body).find((node) => node.getAttribute("role") === "radiogroup");
    assert.ok(group !== undefined, "the discipline filter is a radiogroup of chips");
    const chips = allNodes(group).filter((node) => node.getAttribute("role") === "radio");
    assert.deepEqual(
      chips.map((chip) => textOf(chip).trim()),
      ["Todas", "Callister caps 4-5", "Física Básica"],
    );
    assert.ok(byClass(body, "choice-chips").length > 0);

    const physics = chips.find((chip) => textOf(chip).trim() === "Física Básica");
    assert.ok(physics !== undefined);
    physics.dispatchEvent(new dom.window.Event("click"));
    assert.match(textOf(body), /Reconhecer as leis de Newton/u);
    assert.equal(textOf(body).includes("Aplicar os conceitos do capítulo 2"), false);
    const query = dom.location.hash.slice(dom.location.hash.indexOf("?") + 1);
    assert.equal(new URLSearchParams(query).get("d"), "Física Básica");
  });

  it("an empty routine links to the routine settings", () => {
    const { body } = render(makeView({ routine: null }));
    const routine = byClass(body, "reviews-routine")[0];
    assert.ok(routine !== undefined);
    assert.match(textOf(routine), /Você ainda não definiu uma rotina\./u);
    const link = allNodes(routine).find((node) => tagOf(node) === "a" && textOf(node).trim() === "Definir rotina");
    assert.ok(link !== undefined, "the empty routine has the Definir rotina link");
    assert.equal(link.getAttribute("href"), "#/config/rotina");
  });
});
