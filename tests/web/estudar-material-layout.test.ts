/**
 * S-273 — Estudar with a material open fits the window, hidden elements stay
 * hidden, the side column says each thing once, and the reading card aligns
 * with the page header.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { before, describe, it } from "node:test";

import { createDom, installDom } from "./dom-shim.ts";

const APP_CSS = new URL("../../web/public/app.css", import.meta.url);
const ESTUDAR_CSS = new URL("../../web/public/areas/estudar.css", import.meta.url);
const ESTUDAR_URL = new URL("../../web/public/areas/estudar.js", import.meta.url).href;
const CONTEXT_URL = new URL("../../web/public/shell/context.js", import.meta.url).href;
const HEADER_URL = new URL("../../web/public/shell/header.js", import.meta.url).href;
const PAGE_HREF = "http://127.0.0.1:9/?t=estudar-material-layout-273";

interface CssRule {
  selectors: string[];
  body: string;
}

interface ElementLike {
  tag: string;
  id: string;
  className: string;
  textContent: string;
  href: string;
  hidden: boolean;
  open: boolean;
  parentNode: ElementLike | null;
  children: ElementLike[];
  querySelector(selector: string): ElementLike | null;
  append(...nodes: unknown[]): void;
  remove(): void;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
}

interface DocumentLike {
  body: ElementLike;
  createElement(tag: string): ElementLike;
  getElementById(id: string): ElementLike | null;
}

interface ContextModule {
  createContextColumnController(runtime: Record<string, unknown>): unknown;
  renderContextColumn(
    container: ElementLike,
    area: string,
    state: Record<string, unknown>,
    doc: DocumentLike,
  ): ElementLike;
}

interface EstudarModule {
  renderMaterialSide(history: unknown, container: ElementLike, doc: DocumentLike): void;
}

interface HeaderModule {
  styleSwitchMaterial(control: ElementLike | null): ElementLike | null;
}

let context: ContextModule;
let estudar: EstudarModule;
let header: HeaderModule;

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function cssRules(css: string): CssRule[] {
  return [...stripComments(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
    selectors: (match[1] ?? "")
      .split(",")
      .map((selector) => selector.trim())
      .filter((selector) => selector.length > 0),
    body: match[2] ?? "",
  }));
}

function ruleFor(rules: CssRule[], predicate: (rule: CssRule) => boolean): CssRule {
  const found = rules.find(predicate);
  assert.ok(found, "the expected CSS rule exists");
  return found;
}

function allNodes(node: ElementLike | null): ElementLike[] {
  if (node === null) return [];
  return [node, ...node.children.flatMap(allNodes)];
}

function byTag(root: ElementLike | null, tag: string): ElementLike[] {
  return allNodes(root).filter((node) => node.tag.toLowerCase() === tag);
}

function hasClass(node: ElementLike, name: string): boolean {
  return node.className.split(/\s+/u).includes(name);
}

before(async () => {
  const dom = createDom({ href: PAGE_HREF, hash: "#/estudar/callister" });
  installDom(dom);
  context = (await import(CONTEXT_URL)) as ContextModule;
  estudar = (await import(ESTUDAR_URL)) as EstudarModule;
  header = (await import(HEADER_URL)) as HeaderModule;
});

describe("S-273 — Estudar material layout", () => {
  it("app.css hides any element with the hidden attribute, even with a display set by class", () => {
    const rules = cssRules(readFileSync(APP_CSS, "utf8"));
    const rule = ruleFor(rules, (entry) => entry.selectors.includes("[hidden]"));
    assert.match(rule.body, /display\s*:\s*none\s*!important/u);
  });

  it("with a material open, the main column is a column flex of header, reader (flex 1, min-height 0, overflow auto) and composer", () => {
    const css = `${readFileSync(APP_CSS, "utf8")}\n${readFileSync(ESTUDAR_CSS, "utf8")}`;
    const rules = cssRules(css);
    const main = ruleFor(
      rules,
      (entry) =>
        entry.selectors.some((selector) => selector.includes("#main-column") && selector.includes(":has(")) &&
        /flex-direction\s*:\s*column/u.test(entry.body),
    );
    assert.match(main.body, /display\s*:\s*flex/u);

    const reader = ruleFor(
      rules,
      (entry) =>
        entry.selectors.some(
          (selector) =>
            (selector.includes("#study-pages") || selector.includes(".study-pages-column")) &&
            selector.includes(":has("),
        ) && /flex\s*:\s*1/u.test(entry.body),
    );
    assert.match(reader.body, /min-height\s*:\s*0/u);
    assert.match(reader.body, /overflow(?:-y)?\s*:\s*auto/u);

    const composer = ruleFor(
      rules,
      (entry) =>
        entry.selectors.some((selector) => selector.includes("footer") && selector.includes(":has(")) &&
        /flex\s*:\s*0\s+0\s+auto/u.test(entry.body),
    );
    assert.match(composer.body, /margin-top\s*:\s*auto/u);
  });

  it("the document does not scroll in Estudar with a material open", () => {
    const appRules = cssRules(readFileSync(APP_CSS, "utf8"));
    const lock = ruleFor(
      appRules,
      (entry) =>
        entry.selectors.some((selector) => selector.startsWith("html") && selector.includes(":has(")) &&
        entry.selectors.some((selector) => selector.startsWith("body") && selector.includes(":has(")),
    );
    assert.match(lock.body, /height\s*:\s*100%/u);
    assert.match(lock.body, /overflow\s*:\s*hidden/u);

    const estudarCss = stripComments(readFileSync(ESTUDAR_CSS, "utf8"));
    assert.doesNotMatch(estudarCss, /calc\(\s*100vh\s*-/u);
    assert.doesNotMatch(estudarCss, /100vh\s*-\s*\d+px/u);
  });

  it("Detalhes técnicos is in the side column, closed", () => {
    const dom = createDom({ href: PAGE_HREF, hash: "#/estudar/callister" });
    const doc = dom.document as unknown as DocumentLike;
    const conversation = doc.createElement("section");
    conversation.id = "conversation";
    const legacyToggle = doc.createElement("button");
    legacyToggle.id = "details-toggle";
    legacyToggle.className = "details-toggle";
    legacyToggle.textContent = "detalhes técnicos";
    conversation.append(legacyToggle);
    const column = doc.createElement("aside");
    column.id = "context-column";
    doc.body.append(conversation, column);

    const runtime = {
      document: doc,
      window: dom.window,
      currentArea: "estudar",
      state: {},
      contextState: () => ({}),
    };
    context.createContextColumnController(runtime);

    const details = byTag(column, "details").find((node) =>
      allNodes(node).some((child) => child.textContent === "Detalhes técnicos"),
    );
    assert.ok(details, "the side column carries a Detalhes técnicos disclosure");
    assert.equal(details.open, false, "the disclosure starts closed");
    assert.equal(details.parentNode, column, "the disclosure sits in the side column");
    assert.equal(doc.getElementById("details-toggle"), null, "the old main-column toggle is gone");
    assert.equal(
      allNodes(conversation).some((node) => node.id === "details-toggle"),
      false,
    );
  });

  it("with a material open the generic Estudar card is not in the side column", () => {
    const dom = createDom({ href: PAGE_HREF, hash: "#/estudar/callister" });
    const doc = dom.document as unknown as DocumentLike;
    const container = doc.createElement("section");
    const state = {
      studyMaterialId: "callister",
      status: "fase=Target · fonte=visible · hint=none · slots=0/3",
      widget: ["NOW   Aplicar os conceitos do capítulo 2"],
    };

    context.renderContextColumn(container, "estudar", state, doc);
    assert.equal(container.children.length, 0, "no generic area card is painted over the material panel");
    assert.equal(
      allNodes(container).some((node) => hasClass(node, "context-area")),
      false,
      "the context-area card is absent",
    );
    assert.equal(container.textContent.includes("Escolha um capítulo na Biblioteca ou retome de onde parou."), false);

    const docWithSide = dom.document as unknown as DocumentLike;
    const side = docWithSide.createElement("section");
    side.id = "estudar-material-side";
    side.hidden = false;
    docWithSide.body.append(side);
    const second = docWithSide.createElement("section");
    context.renderContextColumn(second, "estudar", state, docWithSide);
    assert.equal(second.children.length, 0, "the open material side panel also suppresses the generic card");

    side.hidden = true;
    const plain = docWithSide.createElement("section");
    context.renderContextColumn(
      plain,
      "estudar",
      {
        status: "fase=Target · fonte=visible",
        widget: ["NOW   Aplicar os conceitos do capítulo 2"],
      },
      docWithSide,
    );
    assert.ok(
      allNodes(plain).some((node) => hasClass(node, "context-area")),
      "without a material the Estudar card still appears",
    );
  });

  it("repeated attempts collapse to one line with a count and at most 3 lines show", () => {
    const dom = createDom({ href: PAGE_HREF, hash: "#/estudar/callister" });
    const doc = dom.document as unknown as DocumentLike;
    const container = doc.createElement("section");
    const history = {
      sourceId: "callister",
      attempts: [
        { prompt: "Aplicar os conceitos do capítulo 2", result: "certo" },
        { prompt: "Aplicar os conceitos do capítulo 2", result: "certo" },
        { prompt: "Outra pergunta", result: "errado" },
        { prompt: "Terceira pergunta", result: "errado" },
        { prompt: "Quarta pergunta", result: "certo" },
        { prompt: "Quinta pergunta", result: "certo" },
      ],
      gaps: [],
    };
    estudar.renderMaterialSide(history, container, doc);
    const rows = allNodes(container).filter((node) => hasClass(node, "estudar-material-attempt"));
    const visible = rows.filter((node) => node.hidden !== true);
    assert.ok(visible.length <= 3, "at most three attempt lines are shown");
    assert.ok(
      visible.some((node) => node.textContent === "Aplicar os conceitos do capítulo 2 · certo · 2×"),
      "repeated statements collapse to one line with a count",
    );
  });

  it("Trocar de material is a quiet button, not a bare link", () => {
    const dom = createDom({ href: PAGE_HREF, hash: "#/estudar/callister" });
    const doc = dom.document as unknown as DocumentLike;
    const control = doc.createElement("a");
    control.className = "estudar-switch-material";
    control.textContent = "Trocar de material";
    control.href = "#/estudar?escolher=1";
    header.styleSwitchMaterial(control);
    assert.equal(control.tag.toLowerCase(), "a", "the existing link and href stay intact");
    assert.equal(hasClass(control, "btn"), true);
    assert.equal(hasClass(control, "btn--quiet"), true);
    assert.equal(hasClass(control, "estudar-switch-material"), true);
  });

  it("the reading card uses the same horizontal padding as the page header", () => {
    const appCss = stripComments(readFileSync(APP_CSS, "utf8"));
    const estudarCss = stripComments(readFileSync(ESTUDAR_CSS, "utf8"));
    const headerRule = ruleFor(
      cssRules(appCss),
      (entry) => entry.selectors.includes("header") && entry.selectors.includes(".page-header"),
    );
    const cardRule = ruleFor(cssRules(estudarCss), (entry) => entry.selectors.includes(".study-reading-card"));
    const headerPadding = /padding\s*:\s*[^;]*var\(--space-6\)[^;]*;/u.exec(headerRule.body);
    assert.ok(headerPadding, "the page header uses the shared 32 px horizontal padding");
    assert.match(cardRule.body, /padding\s*:\s*0\s+var\(--space-6\)/u);
    assert.match(cardRule.body, /var\(--space-6\)/u);

    const columnRule = ruleFor(cssRules(estudarCss), (entry) => entry.selectors.includes(".study-pages-column"));
    assert.match(
      columnRule.body,
      /(?:margin-top|padding-top)\s*:\s*var\(--space-4\)/u,
      "a gap separates the review line and the card",
    );
  });
});
