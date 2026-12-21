/**
 * S-179 — Início follows `docs/design/v3.2/Inicio.dc.html`.
 *
 * The plan is a list of time blocks (review, concurso, continue), each with its
 * minutes and one action; "Hoje é diferente", the active concurso and the week
 * live in their own cards of the context column. The context column's raw
 * monospace widget lines become one formatted card (target, phase, budget).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  href: string;
  value: string;
  type: string;
  attrs: Record<string, string>;
  children: FakeNode[];
  listeners: Record<string, (() => void)[]>;
  append(...nodes: FakeNode[]): void;
  replaceChildren(...nodes: FakeNode[]): void;
  setAttribute(name: string, value: string): void;
  addEventListener(type: string, listener: () => void): void;
  dispatch(type: string): void;
}

interface FakeDocument {
  createElement(tag: string): FakeNode;
}

interface InicioModule {
  renderInicio(view: unknown, body: FakeNode, onCommand: (command: string) => void, doc?: FakeDocument): void;
}

interface WidgetCardModule {
  renderWidgetCard(
    container: FakeNode,
    state: { status?: string | null; lines?: string[] },
    doc: FakeDocument,
  ): FakeNode;
}

const INICIO_URL = new URL("../../web/public/areas/inicio.js", import.meta.url).href;
const WIDGET_CARD_URL = new URL("../../web/public/widget-card.js", import.meta.url).href;

function fakeNode(tag: string): FakeNode {
  return {
    tag,
    className: "",
    textContent: "",
    href: "",
    value: "",
    type: "",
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

function allNodes(node: FakeNode): FakeNode[] {
  return [node, ...node.children.flatMap(allNodes)];
}

function textOf(node: FakeNode): string {
  return [node.textContent, ...node.children.map(textOf)].filter((part) => part.length > 0).join(" ");
}

function hasClass(node: FakeNode, name: string): boolean {
  return node.className.split(/\s+/).includes(name);
}

function findByClass(root: FakeNode, name: string): FakeNode[] {
  return allNodes(root).filter((node) => hasClass(node, name));
}

function planView() {
  return {
    area: "inicio",
    date: "2026-11-30",
    dateLabel: "segunda, 30 de novembro",
    greeting: "Boa noite",
    routine: {
      timeZone: "UTC",
      minutes: 120,
      slots: [{ start: "19:00", end: "21:00" }],
      exception: false,
      label: "19:00–21:00",
    },
    plan: [
      { kind: "review", label: "Revisão · bragg-law", minutes: 5, command: "/retrieve" },
      { kind: "concurso", label: "Concurso · ENADE", minutes: 40, command: "/study enade" },
      { kind: "continue", label: "Continuar · cap. 2", minutes: 30, command: "/study livro --chapter 2" },
    ],
    plannedMinutes: 75,
    minutesAvailable: 120,
    concurso: {
      profileId: "enade-2026",
      title: "ENADE 2026 · Eng. Computação",
      studied: 7,
      total: 20,
      percent: 0.35,
      weakest: { label: "algoritmos", targetId: "algoritmos", percent: 0.31 },
      actions: [{ label: "estudar o mais fraco", command: "/study algoritmos" }],
    },
    resume: {
      targetId: "livro-cap-2",
      label: "Livro A · cap. 2",
      missing: ["aplicar", "recuperação em outra sessão"],
      command: "/study livro-cap-2",
    },
    week: [
      { date: "2026-11-30", weekday: 1, minutes: 105, exception: false, label: "seg", note: null },
      { date: "2026-12-01", weekday: 2, minutes: 0, exception: true, label: "ter", note: "sem estudo" },
    ],
    actions: [],
  };
}

describe("S-179 — Início layout", () => {
  it("the plan renders as blocks with minutes and an action", async () => {
    const inicio = (await import(INICIO_URL)) as InicioModule;
    const body = fakeNode("div");

    inicio.renderInicio(planView(), body, () => {}, fakeDocument());

    const blocks = findByClass(body, "inicio-block");
    assert.equal(blocks.length, 3, "one card per plan block");
    assert.deepEqual(
      blocks.map((block) => block.className),
      ["inicio-block review", "inicio-block concurso", "inicio-block continue"],
      "review, concurso and continue keep their order",
    );

    for (const block of blocks) {
      assert.match(textOf(block), /\d+ min/, "each block shows its minutes");
      assert.ok(
        allNodes(block).some((node) => node.tag === "button"),
        `the '${block.className}' block offers an action`,
      );
    }

    const context = findByClass(body, "inicio-context")[0];
    assert.ok(context, "a context column holds the side cards");
    assert.equal(findByClass(context, "inicio-different").length, 1, "Hoje é diferente is its own card");
    assert.match(textOf(findByClass(context, "inicio-different")[0] as FakeNode), /Hoje é diferente/);
    assert.equal(findByClass(context, "inicio-concurso").length, 1, "the active concurso has its card");
    assert.equal(findByClass(context, "inicio-week").length, 1, "the week strip is a card");
    assert.match(textOf(body), /ter.*sem estudo/, "a week exception keeps its note");
  });

  it("the context column shows a formatted card, not raw widget lines", async () => {
    const widgetCard = (await import(WIDGET_CARD_URL)) as WidgetCardModule;
    const container = fakeNode("div");

    widgetCard.renderWidgetCard(
      container,
      {
        status: "fase=Explain · fonte=hidden · hint=none · slots=1/3",
        lines: [
          "NOW   Lei de Bragg",
          "GAP   sem_modelo",
          "NEXT  advance | answer",
          "orçamento: US$ 0,10 / US$ 0,50 sessão · US$ 1,00 / US$ 10,00 mês",
        ],
      },
      fakeDocument(),
    );

    assert.equal(findByClass(container, "widget-card").length, 1, "one formatted card");
    const text = textOf(container);
    assert.match(text, /Objetivo/);
    assert.match(text, /Lei de Bragg/);
    assert.match(text, /Etapa/);
    assert.match(text, /Explain/);
    assert.match(text, /Orçamento/);
    assert.match(text, /US\$ 0,10/);
    assert.doesNotMatch(text, /NOW {3}/, "the raw NOW line is parsed, not printed");
    assert.equal(
      allNodes(container).filter((node) => hasClass(node, "widget-line")).length,
      0,
      "no monospace widget line survives",
    );
  });
});
