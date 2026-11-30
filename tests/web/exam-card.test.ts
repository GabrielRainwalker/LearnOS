/**
 * S-134 — the simulation card in the web conversation.
 *
 * The card is a plain DOM component with injected document and handlers, so it
 * is tested without a browser. Every answer leaves through the same `onInput`
 * the page wires to `POST /api/input`: an option button sends its letter, the
 * discursive button sends the text and the footer sends `/exam submit` after a
 * confirmation. The report keeps the review buttons and the link to the tab.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

type FakeListener = (event: Record<string, unknown>) => void;

class FakeNode {
  tag: string;
  className = "";
  textContent = "";
  value = "";
  hidden = false;
  rows = 0;
  type = "";
  src = "";
  alt = "";
  placeholder = "";
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  attributes: Record<string, string> = {};
  children: FakeNode[] = [];
  private listeners: Record<string, FakeListener[]> = {};

  constructor(tag: string) {
    this.tag = tag;
  }

  get classList() {
    const owner = this;
    return {
      add(name: string): void {
        const names = new Set(owner.className.split(/\s+/).filter((entry) => entry.length > 0));
        names.add(name);
        owner.className = [...names].join(" ");
      },
      remove(name: string): void {
        owner.className = owner.className
          .split(/\s+/)
          .filter((entry) => entry.length > 0 && entry !== name)
          .join(" ");
      },
      contains(name: string): boolean {
        return owner.className.split(/\s+/).includes(name);
      },
      toggle(name: string, force?: boolean): void {
        const present = owner.classList.contains(name);
        const next = force === undefined ? !present : force;
        if (next) owner.classList.add(name);
        else owner.classList.remove(name);
      },
    };
  }

  append(...nodes: FakeNode[]): void {
    for (const node of nodes) this.children.push(node);
  }

  appendChild(node: FakeNode): void {
    this.children.push(node);
  }

  replaceChildren(...nodes: FakeNode[]): void {
    this.children = [];
    this.append(...nodes);
  }

  addEventListener(type: string, listener: FakeListener): void {
    this.listeners[type] = [...(this.listeners[type] ?? []), listener];
  }

  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
  }

  click(): void {
    for (const listener of this.listeners["click"] ?? []) listener({ type: "click" });
  }

  input(): void {
    for (const listener of this.listeners["input"] ?? []) listener({ type: "input" });
  }
}

interface FakeDocument {
  createElement(tag: string): FakeNode;
}

interface AppModule {
  renderExamCard(
    container: FakeNode,
    view: Record<string, unknown>,
    documentRef: FakeDocument,
    handlers?: Record<string, unknown>,
  ): { element: FakeNode; header: FakeNode; submit: FakeNode };
  renderExamReport(
    container: FakeNode,
    report: Record<string, unknown>,
    documentRef: FakeDocument,
    handlers?: Record<string, unknown>,
  ): { element: FakeNode };
  examHeaderText(view: Record<string, unknown>, now?: number): string;
  examLineCount(text: string): number;
  reviewPrompt(index: number): string;
}

const APP_URL = new URL("../../web/public/app.js", import.meta.url).href;

let cached: Promise<AppModule> | null = null;

function loadApp(): Promise<AppModule> {
  if (cached === null) cached = import(APP_URL) as Promise<AppModule>;
  return cached;
}

function fakeDocument(): { document: FakeDocument; container: FakeNode } {
  return {
    document: {
      createElement(tag: string): FakeNode {
        return new FakeNode(tag);
      },
    },
    container: new FakeNode("#fragment"),
  };
}

function all(node: FakeNode): FakeNode[] {
  return node.children.flatMap((child) => [child, ...all(child)]);
}

function byClass(node: FakeNode, className: string): FakeNode[] {
  return all(node).filter((child) => child.className.split(/\s+/).includes(className));
}

function multipleChoiceView(): Record<string, unknown> {
  return {
    area: "exam.current",
    examId: "exam-active",
    index: 1,
    total: 2,
    kind: "multiple_choice",
    statement: "No circuito da figura, qual é a corrente no resistor?",
    options: ["1 A", "2 A", "3 A", "4 A", "5 A"],
    figureIds: ["fig-q1"],
    deadlineAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
  };
}

describe("S-134 — exam card", () => {
  it("clicking an option posts the letter as input", async () => {
    const app = await loadApp();
    const { document: doc, container } = fakeDocument();
    const sent: string[] = [];

    const record = app.renderExamCard(container, multipleChoiceView(), doc, {
      onInput: (text: string) => sent.push(text),
      figureUrl: (assetId: string) => `/api/figure/${assetId}`,
    });

    assert.match(record.header.textContent ?? "", /questão 1\/2 · \d{2}:\d{2} restantes/);
    assert.ok(
      all(container).some((node) => node.tag === "p" && node.textContent.includes("corrente no resistor")),
      "the statement is on the card",
    );
    assert.ok(
      all(container).some((node) => node.tag === "img" && node.src === "/api/figure/fig-q1"),
      "the current question's figure is inline",
    );

    const options = byClass(container, "exam-option");
    assert.equal(options.length, 5, "one button per option");
    assert.equal(options[0]?.textContent, "A) 1 A");
    options[1]?.click();

    assert.deepEqual(sent, ["B"], "the letter goes through the same input as typing");
  });

  it("submit asks for confirmation and posts /exam submit", async () => {
    const app = await loadApp();
    const { document: doc, container } = fakeDocument();
    const sent: string[] = [];
    let accepted = false;
    let asked = 0;

    app.renderExamCard(container, multipleChoiceView(), doc, {
      onInput: (text: string) => sent.push(text),
      confirm: () => {
        asked += 1;
        return accepted;
      },
    });

    const submit = byClass(container, "exam-submit")[0];
    assert.ok(submit, "the footer has the submit button");
    assert.equal(submit.textContent, "Entregar simulado");

    submit.click();
    assert.equal(asked, 1, "the click asks for confirmation");
    assert.deepEqual(sent, [], "a refused confirmation sends nothing");

    accepted = true;
    submit.click();
    assert.equal(asked, 2);
    assert.deepEqual(sent, ["/exam submit"]);
  });

  it("after submission the card shows the report and explain buttons", async () => {
    const app = await loadApp();
    const { document: doc, container } = fakeDocument();
    const sent: string[] = [];
    const opened: string[] = [];

    app.renderExamCard(container, multipleChoiceView(), doc, { onInput: (text: string) => sent.push(text) });
    assert.equal(byClass(container, "exam-submit").length, 1, "the card starts in exam mode");

    const report = {
      examId: "exam-active",
      reportText: "RELATÓRIO · 1/2 · q-1 correta, q-2 errada",
      items: [
        { questionId: "q-1", outcome: "correct" },
        { questionId: "q-2", outcome: "wrong" },
      ],
    };
    app.renderExamReport(container, report, doc, {
      onInput: (text: string) => sent.push(text),
      open: (view: string) => opened.push(view),
    });

    assert.equal(byClass(container, "exam-submit").length, 0, "the question card was replaced");
    const text = all(container)
      .map((node) => node.textContent)
      .join("\n");
    assert.ok(text.includes("RELATÓRIO · 1/2"), "the stored report is shown");

    const explain = byClass(container, "exam-explain");
    assert.equal(explain.length, 2, "one explain button per question");
    assert.equal(explain[0]?.textContent, "Explicar a questão 1");
    explain[0]?.click();
    assert.deepEqual(sent, ["Explique a questão 1 do simulado."], "the usual review prompt is sent");

    const link = byClass(container, "exam-report-link")[0];
    assert.ok(link, "the report links to the stored simulations");
    link.click();
    assert.deepEqual(opened, ["provas.simulados"]);
  });
});
