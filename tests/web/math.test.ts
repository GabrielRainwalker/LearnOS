/**
 * S-143 — LaTeX from the tutor is rendered with KaTeX.
 *
 * The splitter, the text-only fallback and the subscript proof run against a
 * tiny injected document, so no browser is needed. The exam card is rendered
 * with the same fake document to prove statements and options take the same
 * path. The last test checks the vendor route the browser loads KaTeX from.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { WEB_ROUTES } from "../../web/server.ts";

interface MathSegment {
  kind: "text" | "inline" | "display";
  value: string;
}

class FakeNode {
  tag: string | null;
  nodeType: number;
  textContent = "";
  className = "";
  innerHTML = "";
  style: Record<string, string> = {};
  children: FakeNode[] = [];

  constructor(tag: string | null, nodeType = 1) {
    this.tag = tag;
    this.nodeType = nodeType;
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

  addEventListener(): void {
    // The tests never click a KaTeX node.
  }

  setAttribute(): void {
    // Attributes are irrelevant to the math path.
  }
}

interface FakeDocument {
  createElement(tag: string): FakeNode;
  createTextNode(text: string): FakeNode;
  createDocumentFragment(): FakeNode;
}

interface MathModule {
  splitMath(text: string): MathSegment[];
  renderMath(text: string, doc?: FakeDocument): FakeNode;
}

interface ConcursosModule {
  renderExamCard(
    container: FakeNode,
    view: Record<string, unknown>,
    doc: FakeDocument,
    handlers?: Record<string, unknown>,
  ): { element: FakeNode };
}

const MATH_URL = new URL("../../web/public/math.js", import.meta.url).href;
const CONCURSOS_URL = new URL("../../web/public/areas/concursos.js", import.meta.url).href;

let cachedMath: Promise<MathModule> | null = null;

function loadMath(): Promise<MathModule> {
  if (cachedMath === null) cachedMath = import(MATH_URL) as Promise<MathModule>;
  return cachedMath;
}

function loadConcursos(): Promise<ConcursosModule> {
  return import(CONCURSOS_URL) as Promise<ConcursosModule>;
}

function fakeDocument(): { document: FakeDocument } {
  return {
    document: {
      createElement(tag: string): FakeNode {
        return new FakeNode(tag);
      },
      createTextNode(text: string): FakeNode {
        const node = new FakeNode(null, 3);
        node.textContent = text;
        return node;
      },
      createDocumentFragment(): FakeNode {
        return new FakeNode(null, 11);
      },
    },
  };
}

function all(node: FakeNode): FakeNode[] {
  return [node, ...node.children.flatMap((child) => all(child))];
}

function byClass(node: FakeNode, className: string): FakeNode[] {
  return all(node).filter((child) => child.className.split(/\s+/).includes(className));
}

function textOf(node: FakeNode): string {
  return all(node)
    .filter((child) => child.nodeType === 3)
    .map((child) => child.textContent)
    .join("");
}

describe("S-143 — KaTeX rendering", () => {
  it("splitMath separates inline, display and plain text", async () => {
    const math = await loadMath();

    assert.deepEqual(math.splitMath("Seja $d_{hkl}$ e também $$a^2+b^2$$ agora."), [
      { kind: "text", value: "Seja " },
      { kind: "inline", value: "d_{hkl}" },
      { kind: "text", value: " e também " },
      { kind: "display", value: "a^2+b^2" },
      { kind: "text", value: " agora." },
    ]);
  });

  it("an escaped dollar and code spans are not math", async () => {
    const math = await loadMath();

    assert.deepEqual(math.splitMath("custa \\$5, veja `$x$ $y$` e $z$"), [
      { kind: "text", value: "custa $5, veja `$x$ $y$` e " },
      { kind: "inline", value: "z" },
    ]);

    const fenced = "```\nconst par = `$x$`;\n```";
    assert.deepEqual(math.splitMath(fenced), [{ kind: "text", value: fenced }]);
  });

  it("d_{hkl} renders hkl as a subscript", async () => {
    const math = await loadMath();
    const { document: doc } = fakeDocument();

    const fragment = math.renderMath("O espaçamento $d_{hkl}$ vem da lei de Bragg.", doc);
    const [katexNode] = byClass(fragment, "math-inline");
    assert.ok(katexNode, "inline math becomes a KaTeX node");
    assert.match(katexNode.innerHTML, /<msub><mi>d<\/mi><mrow><mi>h<\/mi><mi>k<\/mi><mi>l<\/mi><\/mrow><\/msub>/);
    assert.match(katexNode.innerHTML, /class="msupsub"/);
    assert.equal(textOf(fragment), "O espaçamento  vem da lei de Bragg.", "the TeX source never leaks as plain text");
  });

  it("invalid LaTeX renders as source text and never throws", async () => {
    const math = await loadMath();
    const { document: doc } = fakeDocument();

    const fragment = math.renderMath("Veja $\\frac{a}$ agora.", doc);
    const [katexNode] = byClass(fragment, "math-inline");
    assert.ok(katexNode);
    assert.match(katexNode.innerHTML, /class="katex-error"/);
    assert.match(katexNode.innerHTML, /\\frac\{a\}/);
    assert.match(katexNode.innerHTML, /color:#cc0000/);

    const unterminated = math.renderMath("preço $ 5", doc);
    assert.equal(textOf(unterminated), "preço $ 5", "an unmatched dollar stays plain text");

    assert.doesNotThrow(() => math.renderMath("$\\sqrt$", doc));
  });

  it("model text outside math is inserted as text, never as HTML", async () => {
    const math = await loadMath();
    const { document: doc } = fakeDocument();

    const hostile = '<img src=x onerror="alert(1)">$x$<script>alert(2)</script>';
    const fragment = math.renderMath(hostile, doc);
    const nodes = all(fragment);

    assert.ok(!nodes.some((node) => node.tag === "img" || node.tag === "script"), "model text creates no elements");
    assert.equal(
      textOf(fragment),
      '<img src=x onerror="alert(1)"><script>alert(2)</script>',
      "the markup arrives as literal characters",
    );
    const [katexNode] = byClass(fragment, "math-inline");
    assert.ok(katexNode, "the math next to the hostile text still renders");
    assert.match(katexNode.innerHTML, /^<span class="katex"/);
  });

  it("the katex route is read-only and classified", () => {
    const routes = WEB_ROUTES.filter((route) => route.pattern.startsWith("/vendor/katex/"));
    assert.equal(routes.length, 1, "one row documents the KaTeX prefix route");
    const [route] = routes;
    assert.ok(route);
    assert.equal(route.method, "GET");
    assert.equal(route.access, "read");
    assert.equal(route.closure, "none");
  });

  it("the exam card renders statements and options with KaTeX", async () => {
    const concursos = await loadConcursos();
    const { document: doc } = fakeDocument();
    const container = new FakeNode("#fragment");

    concursos.renderExamCard(
      container,
      {
        examId: "exam-1",
        index: 1,
        total: 1,
        kind: "multiple_choice",
        statement: "Calcule o espaçamento $d_{hkl}$.",
        options: ["$a=1$", "$b=2$"],
      },
      doc,
      {},
    );

    const [statement] = byClass(container, "question-statement");
    assert.ok(statement);
    assert.ok(
      all(statement).some((node) => node.innerHTML.includes("msupsub")),
      "the statement's subscript is KaTeX output",
    );

    const options = byClass(container, "exam-option");
    assert.equal(options.length, 2);
    for (const option of options) {
      assert.ok(
        all(option).some((node) => node.innerHTML.includes('class="katex"')),
        "the option's math is KaTeX output",
      );
    }
  });
});
