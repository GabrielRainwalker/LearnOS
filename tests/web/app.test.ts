/**
 * S-111 — the web page's pure view-model reducer and its minimal markdown.
 *
 * These tests are DOM-free: they import `web/public/app.js` as a module, drive
 * it with the session and extension-UI records Pi emits in RPC mode, and use a
 * tiny fake document to prove that message text reaches `textContent` and never
 * becomes markup.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

interface ViewMessage {
  role: string;
  text: string;
  streaming: boolean;
}

interface Toast {
  id: number;
  message: string;
  type: string;
}

interface ViewState {
  messages: ViewMessage[];
  widget: string[];
  status: string | null;
  toasts: Toast[];
  nextToastId: number;
  piExited: boolean;
}

interface MarkdownBlock {
  type: "paragraph" | "code" | "list";
  text?: string;
  ordered?: boolean;
  items?: string[];
}

interface FakeNode {
  tag: string;
  textContent: string;
  children: FakeNode[];
  appendChild(child: FakeNode): void;
  replaceChildren(...children: FakeNode[]): void;
}

interface FakeDocument {
  createElement(tag: string): FakeNode;
}

interface AppModule {
  initialState(): ViewState;
  reduce(state: ViewState, event: Record<string, unknown>): ViewState;
  markdownBlocks(text: string): MarkdownBlock[];
  renderMarkdown(container: FakeNode, text: string, document: FakeDocument): void;
  visibleWidgetLines(state: ViewState): string[];
  dismissToast(state: ViewState, id: number): ViewState;
}

const APP_URL = new URL("../../web/public/app.js", import.meta.url).href;

let cached: Promise<AppModule> | null = null;

function loadApp(): Promise<AppModule> {
  if (cached === null) cached = import(APP_URL) as Promise<AppModule>;
  return cached;
}

function fakeNode(tag: string): FakeNode {
  return {
    tag,
    textContent: "",
    children: [],
    appendChild(child: FakeNode): void {
      this.children.push(child);
    },
    replaceChildren(...children: FakeNode[]): void {
      this.children = children;
    },
  };
}

function fakeDocument(): { document: FakeDocument; container: FakeNode } {
  return {
    document: {
      createElement(tag: string): FakeNode {
        return fakeNode(tag);
      },
    },
    container: fakeNode("#fragment"),
  };
}

function tagsOf(node: FakeNode): string[] {
  return node.children.flatMap((child) => [child.tag, ...tagsOf(child)]);
}

describe("S-111 — web conversation and widget", () => {
  it("message deltas accumulate into one tutor message", async () => {
    const app = await loadApp();
    let state = app.initialState();

    state = app.reduce(state, { type: "message_start", message: { role: "assistant", content: [] } });
    state = app.reduce(state, {
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Olá" },
    });
    state = app.reduce(state, {
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: ", tutor" },
    });
    state = app.reduce(state, {
      type: "message_end",
      message: { role: "assistant", content: [{ type: "text", text: "Olá, tutor" }] },
    });

    assert.equal(state.messages.length, 1);
    assert.equal(state.messages[0]?.role, "tutor");
    assert.equal(state.messages[0]?.text, "Olá, tutor");
    assert.equal(state.messages[0]?.streaming, false);
  });

  it("widget and status events replace the widget lines", async () => {
    const app = await loadApp();
    let state = app.initialState();

    state = app.reduce(state, {
      type: "extension_ui_request",
      method: "setWidget",
      widgetKey: "learning-os",
      widgetLines: ["NOW   Bragg", "GAP   —"],
    });
    state = app.reduce(state, {
      type: "extension_ui_request",
      method: "setStatus",
      statusKey: "learning-os",
      statusText: "fase=explain · fonte=hidden · hint=none · slots=0/3",
    });
    state = app.reduce(state, {
      type: "extension_ui_request",
      method: "notify",
      message: "Learning_OS: alvo 'bragg' não existe.",
      notifyType: "error",
    });

    assert.deepEqual(state.widget, ["NOW   Bragg", "GAP   —"]);
    assert.equal(state.status, "fase=explain · fonte=hidden · hint=none · slots=0/3");
    assert.equal(state.toasts.length, 1);
    assert.equal(state.toasts[0]?.type, "error");

    state = app.reduce(state, {
      type: "extension_ui_request",
      method: "setWidget",
      widgetKey: "learning-os",
      widgetLines: ["NEXT  advance | answer"],
    });
    assert.deepEqual(state.widget, ["NEXT  advance | answer"]);
    assert.deepEqual(app.visibleWidgetLines(state), [
      "fase=explain · fonte=hidden · hint=none · slots=0/3",
      "NEXT  advance | answer",
    ]);

    state = app.reduce(state, { type: "extension_ui_request", method: "setStatus", statusKey: "learning-os" });
    assert.equal(state.status, null);
  });

  it("message text is never interpreted as HTML", async () => {
    const app = await loadApp();
    const malicious = '<img src=x onerror="alert(1)"><script>alert(2)</script>';

    const blocks = app.markdownBlocks(malicious);
    assert.deepEqual(blocks, [{ type: "paragraph", text: malicious }]);

    const { document: doc, container } = fakeDocument();
    app.renderMarkdown(container, malicious, doc);

    assert.equal(container.children.length, 1);
    const paragraph = container.children[0];
    assert.equal(paragraph?.tag, "p");
    assert.equal(paragraph?.textContent, malicious);
    assert.deepEqual(tagsOf(container), ["p"]);

    const fenced = app.markdownBlocks(`\`\`\`\n${malicious}\n\`\`\``);
    assert.deepEqual(fenced, [{ type: "code", text: malicious }]);
    const code = fakeDocument();
    app.renderMarkdown(code.container, `\`\`\`\n${malicious}\n\`\`\``, code.document);
    assert.deepEqual(tagsOf(code.container), ["pre", "code"]);
    assert.equal(code.container.children[0]?.children[0]?.textContent, malicious);

    let state = app.reduce(app.initialState(), {
      type: "message_end",
      message: { role: "assistant", content: [{ type: "text", text: malicious }] },
    });
    state = app.reduce(state, {
      type: "extension_ui_request",
      method: "notify",
      message: malicious,
      notifyType: "info",
    });
    assert.equal(state.messages[0]?.text, malicious);
    assert.equal(state.toasts[0]?.message, malicious);
  });
});
