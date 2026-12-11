/**
 * S-186 — identifiers survive the web.
 *
 * Learner messages and system notices are plain text: line breaks are kept and
 * nothing is interpreted. Tutor markdown keeps the CommonMark intraword rule for
 * underscores (`sem_execucao` is one word, not emphasis) and code spans are
 * verbatim.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  children: FakeNode[];
  append(...nodes: FakeNode[]): void;
  appendChild(child: FakeNode): void;
  replaceChildren(...children: FakeNode[]): void;
}

interface FakeDocument {
  createElement(tag: string): FakeNode;
}

function fakeNode(tag: string): FakeNode {
  return {
    tag,
    className: "",
    textContent: "",
    children: [],
    append(...nodes: FakeNode[]): void {
      this.children.push(...nodes);
    },
    appendChild(child: FakeNode): void {
      this.children.push(child);
    },
    replaceChildren(...children: FakeNode[]): void {
      this.children = children;
    },
  };
}

function fakeDocument(): FakeDocument {
  return { createElement: (tag) => fakeNode(tag) };
}

/** The visible text of a node tree, in document order. */
function textOf(node: FakeNode): string {
  return [node.textContent, ...node.children.map(textOf)].join("");
}

function descendants(node: FakeNode, tag: string): FakeNode[] {
  const found: FakeNode[] = [];
  for (const child of node.children) {
    if (child.tag === tag) found.push(child);
    found.push(...descendants(child, tag));
  }
  return found;
}

const MARKDOWN_URL = new URL("../../web/public/markdown.js", import.meta.url).href;
const APP_URL = new URL("../../web/public/app.js", import.meta.url).href;

interface MarkdownModule {
  renderMarkdown(container: FakeNode, text: string, documentRef: FakeDocument): void;
}

interface AppModule {
  learnerTranscript(state: Record<string, unknown>): {
    visible: { role: string; text: string; plain?: boolean }[];
  };
  renderPlainText(body: FakeNode, text: string, documentRef: FakeDocument): void;
}

async function loadMarkdown(): Promise<MarkdownModule> {
  return (await import(MARKDOWN_URL)) as MarkdownModule;
}

async function loadApp(): Promise<AppModule> {
  return (await import(APP_URL)) as AppModule;
}

describe("S-186 — underscores in the web", () => {
  it("learner and system text keep underscores and are not interpreted", async () => {
    const app = await loadApp();
    const documentRef = fakeDocument();
    const learner = "/remediate ce_banco_dados\nLearning_OS mantém sem_execucao intacto";
    const system = "treino diagnóstico · sem_execucao · _não é ênfase_";

    const transcript = app.learnerTranscript({
      messages: [
        { role: "learner", text: learner, streaming: false, error: null },
        { role: "system", text: system, streaming: false, error: null, level: "info" },
      ],
      widget: [],
      status: null,
      toasts: [],
      nextToastId: 1,
      piExited: false,
      sourceVisibility: "hidden",
      sourceElements: [],
    });

    assert.equal(transcript.visible.length, 2, "both entries stay visible");
    for (const message of transcript.visible) {
      assert.equal(message.plain, true, `${message.role} is plain text`);
    }

    const body = fakeNode("div");
    app.renderPlainText(body, learner, documentRef);
    assert.equal(body.children.length, 2, "each line keeps its own break");
    assert.equal(body.children[0]?.textContent, "/remediate ce_banco_dados");
    assert.equal(body.children[1]?.textContent, "Learning_OS mantém sem_execucao intacto");
    assert.equal(body.children.map(textOf).join("\n"), learner, "the whole text survives verbatim");
    assert.deepEqual(descendants(body, "em"), [], "no emphasis is opened");
    assert.deepEqual(descendants(body, "code"), [], "no code span is invented");

    const notice = fakeNode("div");
    app.renderPlainText(notice, system, documentRef);
    assert.equal(textOf(notice), system, "the system notice is shown exactly as written");
    assert.deepEqual(descendants(notice, "em"), [], "_x_ stays literal in a notice");
  });

  it("tutor markdown keeps intraword underscores and code spans", async () => {
    const markdown = await loadMarkdown();
    const documentRef = fakeDocument();
    const container = fakeNode("div");

    markdown.renderMarkdown(
      container,
      "sem_execucao e Learning_OS não são ênfase.\n\nUse `ce_banco_dados` e _ênfase de verdade_.",
      documentRef,
    );

    const paragraphs = container.children.filter((child) => child.tag === "p");
    assert.equal(paragraphs.length, 2);
    assert.equal(
      textOf(paragraphs[0] as FakeNode),
      "sem_execucao e Learning_OS não são ênfase.",
      "the first paragraph is one literal line",
    );
    assert.deepEqual(descendants(paragraphs[0] as FakeNode, "em"), [], "intraword underscores open no emphasis");

    const second = paragraphs[1] as FakeNode;
    const code = descendants(second, "code");
    assert.equal(code.length, 1, "the code span survives");
    assert.equal(code[0]?.textContent, "ce_banco_dados", "the code span is verbatim");
    const emphasis = descendants(second, "em");
    assert.equal(emphasis.length, 1, "_ênfase de verdade_ is emphasis");
    assert.equal(textOf(emphasis[0] as FakeNode), "ênfase de verdade");
    assert.equal(
      textOf(second),
      "Use ce_banco_dados e ênfase de verdade.",
      "the paragraph reads as the source without markers",
    );
  });
});
