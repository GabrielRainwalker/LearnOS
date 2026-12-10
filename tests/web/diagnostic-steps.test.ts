/**
 * S-190 — every diagnostic step shows its way forward.
 *
 * The pinned diagnostic card never dead-ends: `diagnose` shows the four
 * diagnosis buttons, `remediate` shows "Abrir remediação" and "Ir para o
 * reteste", and `retest` shows the question. "Ir para o reteste" sends
 * `/exam next`, exactly the command that resumes the training after remediation.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const SKILL = "fg_formacao_geral";
const EXAM_ID = "diagnostic-session";

interface FakeClassList {
  add(name: string): void;
  remove(name: string): void;
  contains(name: string): boolean;
  toggle(name: string, force?: boolean): void;
}

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  value: string;
  type: string;
  checked: boolean;
  hidden: boolean;
  attrs: Record<string, string>;
  children: FakeNode[];
  listeners: Record<string, ((event?: Record<string, unknown>) => void)[]>;
  classList: FakeClassList;
  append(...nodes: FakeNode[]): void;
  replaceChildren(...nodes: FakeNode[]): void;
  setAttribute(name: string, value: string): void;
  addEventListener(type: string, listener: (event?: Record<string, unknown>) => void): void;
  dispatch(type: string, event?: Record<string, unknown>): void;
}

interface FakeDocument {
  createElement(tag: string): FakeNode;
}

function fakeNode(tag: string): FakeNode {
  const node: FakeNode = {
    tag,
    className: "",
    textContent: "",
    value: "",
    type: "",
    checked: false,
    hidden: false,
    attrs: {},
    children: [],
    listeners: {},
    classList: {
      add(name: string): void {
        const names = new Set(node.className.split(/\s+/).filter((entry) => entry.length > 0));
        names.add(name);
        node.className = [...names].join(" ");
      },
      remove(name: string): void {
        node.className = node.className
          .split(/\s+/)
          .filter((entry) => entry.length > 0 && entry !== name)
          .join(" ");
      },
      contains(name: string): boolean {
        return node.className.split(/\s+/).includes(name);
      },
      toggle(name: string, force?: boolean): void {
        const present = node.classList.contains(name);
        const next = force === undefined ? !present : force;
        if (next) node.classList.add(name);
        else node.classList.remove(name);
      },
    },
    append(...nodes: FakeNode[]): void {
      node.children.push(...nodes);
    },
    replaceChildren(...nodes: FakeNode[]): void {
      node.children = nodes;
    },
    setAttribute(name: string, value: string): void {
      node.attrs[name] = value;
    },
    addEventListener(type: string, listener: (event?: Record<string, unknown>) => void): void {
      const list = node.listeners[type] ?? [];
      list.push(listener);
      node.listeners[type] = list;
    },
    dispatch(type: string, event: Record<string, unknown> = {}): void {
      for (const listener of node.listeners[type] ?? []) listener(event);
    },
  };
  return node;
}

function fakeDocument(): FakeDocument {
  return { createElement: (tag) => fakeNode(tag) };
}

function descendants(node: FakeNode, predicate: (candidate: FakeNode) => boolean): FakeNode[] {
  const found: FakeNode[] = [];
  for (const child of node.children) {
    if (predicate(child)) found.push(child);
    found.push(...descendants(child, predicate));
  }
  return found;
}

function textOf(node: FakeNode): string {
  return [node.textContent, ...node.children.map(textOf)].join(" ").replace(/\s+/g, " ").trim();
}

const ESTUDAR_URL = new URL("../../web/public/areas/estudar.js", import.meta.url).href;

interface EstudarModule {
  renderDiagnosticPinned(
    view: Record<string, unknown>,
    container: FakeNode,
    documentRef: FakeDocument,
    onCommand: (command: string) => void,
  ): void;
}

async function loadEstudar(): Promise<EstudarModule> {
  return (await import(ESTUDAR_URL)) as EstudarModule;
}

/** One pinned-card view, shaped exactly like `exam.current`. */
function diagnosticView(step: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    area: "exam.current",
    mode: "diagnostic",
    step,
    diagnosis: step === "diagnose" ? "sem_modelo" : null,
    skill: SKILL,
    examId: EXAM_ID,
    index: 1,
    total: 3,
    kind: "multiple_choice",
    statement: null,
    options: [],
    figureIds: [],
    deadlineAt: null,
    ...extra,
  };
}

async function renderStep(view: Record<string, unknown>): Promise<{ container: FakeNode; sent: string[] }> {
  const estudar = await loadEstudar();
  const documentRef = fakeDocument();
  const container = fakeNode("section");
  const sent: string[] = [];
  estudar.renderDiagnosticPinned(view, container, documentRef, (command) => sent.push(command));
  return { container, sent };
}

function buttons(container: FakeNode): FakeNode[] {
  return descendants(container, (node) => node.tag === "button");
}

function buttonWith(container: FakeNode, label: string): FakeNode | undefined {
  return buttons(container).find((button) => button.textContent === label);
}

describe("S-190 — the diagnostic card always offers a way forward", () => {
  it("every diagnostic step shows at least one action", async () => {
    const views = [
      diagnosticView("ask", {
        statement: "Em um banco relacional, o que a chave primária garante?",
        options: ["unicidade da linha", "ordem física"],
      }),
      diagnosticView("diagnose", {
        statement: "Em um banco relacional, o que a chave primária garante?",
        options: ["unicidade da linha", "ordem física"],
      }),
      diagnosticView("remediate"),
      diagnosticView("retest", {
        statement: "Qual restrição impede valores nulos?",
        options: ["NOT NULL", "ORDER BY"],
      }),
    ];

    for (const view of views) {
      const step = String(view.step);
      const { container } = await renderStep(view);
      assert.ok(buttons(container).length >= 1, `${step} shows at least one action`);
    }

    const remediate = await renderStep(diagnosticView("remediate"));
    const labels = buttons(remediate.container).map((button) => button.textContent);
    assert.ok(labels.includes("Abrir remediação"), "the remediation stays on the card");
    assert.ok(labels.includes("Ir para o reteste"), "the retest is reachable without typing a command");

    const retest = await renderStep(
      diagnosticView("retest", {
        statement: "Qual restrição impede valores nulos?",
        options: ["NOT NULL", "ORDER BY"],
      }),
    );
    assert.match(textOf(retest.container), /Qual restrição impede valores nulos\?/, "the retest shows its question");
  });

  it("Ir para o reteste sends /exam next", async () => {
    const { container, sent } = await renderStep(diagnosticView("remediate"));
    const retest = buttonWith(container, "Ir para o reteste");
    assert.ok(retest, "the retest button is on the card");
    retest.dispatch("click");
    assert.deepEqual(sent, ["/exam next"]);

    const remediation = buttonWith(container, "Abrir remediação");
    assert.ok(remediation, "the remediation button is on the card");
    remediation.dispatch("click");
    assert.deepEqual(sent, ["/exam next", `/remediate ${SKILL}`]);

    // With no retest question left the card says so and offers the next step.
    const exhausted = await renderStep(diagnosticView("retest", { statement: null, options: [] }));
    assert.match(textOf(exhausted.container), /sem outra questão/i, "the card explains the missing retest");
    const next = buttonWith(exhausted.container, "Próxima questão");
    assert.ok(next, "the card offers the way on");
    next.dispatch("click");
    assert.deepEqual(exhausted.sent, ["/exam next"]);
  });
});
