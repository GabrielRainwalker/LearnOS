/**
 * S-132 — provider errors in the web chat.
 *
 * Pi 1.5.2 `docs/message-types.md` defines `AssistantMessage` with
 * `role: "assistant"`, `stopReason: "pending" | "stop" | "length" | "toolUse" |
 * "error" | "aborted" | "deferred"` and an optional `errorMessage?: string`.
 * A completed message with `stopReason: "error"` (or any non-empty
 * `errorMessage`) must become a red error bubble carrying the provider text,
 * instead of an empty TUTOR bubble. A 401 adds the key hint.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

interface ProviderError {
  message: string;
  hint: string | null;
}

interface ViewMessage {
  role: string;
  text: string;
  streaming: boolean;
  error: ProviderError | null;
}

interface ViewState {
  messages: ViewMessage[];
}

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  children: FakeNode[];
  append(...nodes: FakeNode[]): void;
  appendChild(child: FakeNode): void;
  replaceChildren(...nodes: FakeNode[]): void;
}

interface FakeDocument {
  createElement(tag: string): FakeNode;
}

interface RenderedMessage {
  element: FakeNode;
  body: FakeNode;
}

interface AppModule {
  initialState(): ViewState;
  reduce(state: ViewState, event: Record<string, unknown>): ViewState;
  renderMessage(message: ViewMessage, document: FakeDocument): RenderedMessage;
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
    className: "",
    textContent: "",
    children: [],
    append(...nodes: FakeNode[]): void {
      this.children.push(...nodes);
    },
    appendChild(child: FakeNode): void {
      this.children.push(child);
    },
    replaceChildren(...nodes: FakeNode[]): void {
      this.children = nodes;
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

function textOf(node: FakeNode): string {
  return [node.textContent, ...node.children.map(textOf)].filter((part) => part.length > 0).join("\n");
}

describe("S-132 — provider errors in the chat", () => {
  it("an assistant message with an error stop reason renders an error bubble with the provider message", async () => {
    const app = await loadApp();
    let state = app.initialState();
    state = app.reduce(state, {
      type: "message_end",
      message: {
        role: "assistant",
        content: [],
        stopReason: "error",
        errorMessage: "quota exceeded for this month",
      },
    });

    assert.equal(state.messages.length, 1, "the empty TUTOR bubble becomes one error message");
    const rendered = app.renderMessage(state.messages[0] as ViewMessage, fakeDocument());

    assert.match(rendered.element.className, /message/);
    assert.match(rendered.element.className, /tutor/);
    assert.match(rendered.element.className, /error/);
    assert.match(textOf(rendered.element), /quota exceeded for this month/);
    assert.equal(state.messages[0]?.streaming, false);
  });

  it("a 401 error suggests checking the key in Configuração", async () => {
    const app = await loadApp();
    let state = app.initialState();
    state = app.reduce(state, {
      type: "message_end",
      message: {
        role: "assistant",
        content: [],
        stopReason: "error",
        errorMessage: "401 Unauthorized: authentication failed",
      },
    });

    const rendered = app.renderMessage(state.messages[0] as ViewMessage, fakeDocument());
    assert.equal(state.messages[0]?.error?.hint, "verifique a chave em Configuração");
    assert.match(textOf(rendered.element), /401 Unauthorized/);
    assert.match(textOf(rendered.element), /verifique a chave em Configuração/);
  });
});
