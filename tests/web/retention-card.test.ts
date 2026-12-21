/**
 * S-248 — the "Guardar para lembrar" chapter-end card in Estudar.
 *
 * The renderer receives the picks with reason and page, checks them by default,
 * lists the chapter's other questions by their first words, and sends
 * `/retention decide` with only the checked items. The item prompt reaches the
 * card only while the source is visible and no attempt is open.
 */
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import { createDom, type DomShim, installDom, type ShimDocument, type ShimElement } from "./dom-shim.ts";

const PAGE_HREF = "http://127.0.0.1:9/?t=retention-card-248";
const ESTUDAR_URL = new URL("../../web/public/areas/estudar.js", import.meta.url).href;
const SENTINEL_PROMPT = "PERGUNTA-SENTINELA-2481";

interface RetentionPick {
  itemId: string;
  reason: string;
  kind: string;
  page: number;
  line?: string;
  prompt?: string;
  firstWords?: string;
}

interface RetentionView {
  source: { sourceId: string; title: string };
  chapter: { ord: number; title: string };
  phase: string;
  sourceVisible: boolean;
  retention: {
    sourceId: string;
    chapterOrd: number;
    picks: RetentionPick[];
    items: RetentionPick[];
  };
}

interface EstudarModule {
  renderRetentionCard(
    view: RetentionView,
    container: ShimElement,
    documentRef: ShimDocument,
    onCommand: (command: string) => void,
  ): boolean;
}

let dom: DomShim;
let documentRef: ShimDocument;
let estudar: EstudarModule;

before(async () => {
  dom = createDom({ href: PAGE_HREF, hash: "#/estudar/livro" });
  installDom(dom);
  documentRef = dom.document;
  estudar = (await import(ESTUDAR_URL)) as EstudarModule;
});

function allNodes(node: ShimElement): ShimElement[] {
  return [node, ...node.children.flatMap(allNodes)];
}

function checkboxes(root: ShimElement): ShimElement[] {
  return allNodes(root).filter((node) => node.tag.toLowerCase() === "input" && node.type === "checkbox");
}

function buttonByText(root: ShimElement, label: string): ShimElement | undefined {
  return allNodes(root).find((node) => node.tag.toLowerCase() === "button" && node.textContent === label);
}

function cardView(overrides: Partial<RetentionView> = {}): RetentionView {
  return {
    source: { sourceId: "livro", title: "Biologia Geral" },
    chapter: { ord: 2, title: "Cloroplastos" },
    phase: "Gate",
    sourceVisible: false,
    retention: {
      sourceId: "livro",
      chapterOrd: 2,
      picks: [
        {
          itemId: "livro-cap2-reconhecer-1",
          reason: "A definição central do capítulo.",
          kind: "central",
          page: 216,
          prompt: SENTINEL_PROMPT,
          firstWords: "Qual pigmento",
        },
        {
          itemId: "livro-cap2-reconhecer-2",
          reason: "Pré-requisito do capítulo seguinte.",
          kind: "prerequisite",
          page: 218,
          prompt: "Outra pergunta",
          firstWords: "Como a luz",
        },
      ],
      items: [
        {
          itemId: "livro-cap2-reconhecer-3",
          reason: "",
          kind: "central",
          page: 220,
          firstWords: "Onde ocorre",
          prompt: "Onde ocorre a fotossíntese?",
        },
      ],
    },
    ...overrides,
  };
}

describe("S-248 — Guardar para lembrar card", () => {
  it("the chapter-end card lists picks with reason and page, checked by default", () => {
    const container = documentRef.createElement("div");
    estudar.renderRetentionCard(cardView(), container, documentRef, () => {});
    const text = container.textContent;
    assert.match(text, /Guardar para lembrar/);
    assert.match(text, /A definição central do capítulo\./);
    assert.match(text, /Pré-requisito do capítulo seguinte\./);
    assert.match(text, /pág\. 216/);
    assert.match(text, /pág\. 218/);
    assert.ok(buttonByText(container, "Escolher outra pergunta do capítulo"));

    const boxes = checkboxes(container);
    assert.equal(boxes.length, 2);
    assert.ok(
      boxes.every((box) => box.checked === true),
      "every pick starts checked",
    );

    const pickerButton = buttonByText(container, "Escolher outra pergunta do capítulo");
    assert.ok(pickerButton);
    pickerButton.dispatchEvent({ type: "click" });
    assert.match(container.textContent, /Onde ocorre/);
  });

  it("unchecking a pick and confirming sends retention decide with the kept items", () => {
    const container = documentRef.createElement("div");
    const commands: string[] = [];
    estudar.renderRetentionCard(cardView(), container, documentRef, (command) => commands.push(command));
    const boxes = checkboxes(container);
    assert.equal(boxes.length, 2);
    const second = boxes[1];
    assert.ok(second);
    second.checked = false;
    second.dispatchEvent({ type: "change" });
    const confirm = buttonByText(container, "Confirmar");
    assert.ok(confirm);
    confirm.dispatchEvent({ type: "click" });
    assert.deepEqual(commands, ["/retention decide livro 2 livro-cap2-reconhecer-1"]);
  });

  it("the card never shows an item prompt while the source is hidden", () => {
    const hidden = documentRef.createElement("div");
    estudar.renderRetentionCard(
      cardView({ sourceVisible: false, phase: "ClosedAttempt" }),
      hidden,
      documentRef,
      () => {},
    );
    assert.equal(hidden.textContent.includes(SENTINEL_PROMPT), false);
    assert.match(hidden.textContent, /Qual pigmento/);

    const visible = documentRef.createElement("div");
    estudar.renderRetentionCard(cardView({ sourceVisible: true, phase: "Gate" }), visible, documentRef, () => {});
    assert.equal(visible.textContent.includes(SENTINEL_PROMPT), true);
  });
});
