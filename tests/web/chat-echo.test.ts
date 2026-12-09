/**
 * S-181 — the web conversation shows what the learner sent, names the system in
 * pt-BR and applies the stored theme before the first paint.
 *
 * The page is imported as a module, as `tests/web/app.test.ts` does. The theme
 * test hands the page a document whose system preference is dark and whose
 * stored choice is "claro": the stored choice must win.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

interface ViewMessage {
  role: string;
  text: string;
  streaming: boolean;
  error: unknown;
}

interface ViewState {
  messages: ViewMessage[];
}

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  children: FakeNode[];
  attributes: Map<string, string>;
  append(...nodes: FakeNode[]): void;
  appendChild(child: FakeNode): void;
  replaceChildren(...nodes: FakeNode[]): void;
  setAttribute(name: string, value: string): void;
}

interface FakeDocument {
  createElement(tag: string): FakeNode;
}

interface AppModule {
  initialState(): ViewState;
  reduce(state: ViewState, event: Record<string, unknown>): ViewState;
  renderMessage(message: ViewMessage, document: FakeDocument): { element: FakeNode; body: FakeNode };
  echoLearnerCommand(state: ViewState, text: string): ViewState;
  applyInitialTheme(document: unknown): string;
  roleLabel(role: string): string;
}

const APP_URL = new URL("../../web/public/app.js", import.meta.url).href;
const SHELL_URL = new URL("../../web/public/shell.js", import.meta.url).href;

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
    attributes: new Map<string, string>(),
    append(...nodes: FakeNode[]): void {
      this.children.push(...nodes);
    },
    appendChild(child: FakeNode): void {
      this.children.push(child);
    },
    replaceChildren(...nodes: FakeNode[]): void {
      this.children = nodes;
    },
    setAttribute(name: string, value: string): void {
      this.attributes.set(name, value);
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

describe("S-181 — chat echo, labels and theme", () => {
  it("a sent command appears as the learner's message before its result", async () => {
    const app = await loadApp();
    const command = "/library items callister-4-5 --chapter 1 --n 6";

    let state = app.echoLearnerCommand(app.initialState(), command);
    assert.equal(state.messages.length, 1);
    assert.equal(state.messages[0]?.role, "learner");
    assert.equal(state.messages[0]?.text, command);

    state = app.reduce(state, {
      type: "message_end",
      message: { role: "assistant", content: [{ type: "text", text: "6 itens mantidos" }] },
    });

    assert.deepEqual(
      state.messages.map((entry) => entry.role),
      ["learner", "tutor"],
      "the command comes first, the result after it",
    );
    assert.equal(state.messages[1]?.text, "6 itens mantidos");

    const rendered = app.renderMessage(state.messages[0] as ViewMessage, fakeDocument());
    assert.equal(rendered.element.children[0]?.textContent, "você");
  });

  it("system messages are labelled sistema", async () => {
    const app = await loadApp();
    assert.equal(app.roleLabel("system"), "sistema");
    assert.equal(app.roleLabel("learner"), "você");
    assert.equal(app.roleLabel("tutor"), "tutor");

    const rendered = app.renderMessage(
      { role: "system", text: "a chamada ao modelo passou de 180 s", streaming: false, error: null },
      fakeDocument(),
    );
    assert.equal(rendered.element.children[0]?.textContent, "sistema");
    assert.match(rendered.element.className, /system/);
    assert.doesNotMatch(textOf(rendered.element), /SYSTEM/);
  });

  it("theme claro wins over a dark system preference", async () => {
    const app = await loadApp();
    const shell = (await import(SHELL_URL)) as { THEME_KEY: string };
    const attributes = new Map<string, string>();
    const stored = new Map<string, string>([[shell.THEME_KEY, "light"]]);
    const document = {
      defaultView: {
        localStorage: {
          getItem(key: string): string | null {
            return stored.get(key) ?? null;
          },
          setItem(key: string, value: string): void {
            stored.set(key, value);
          },
        },
        matchMedia(query: string): { matches: boolean } {
          return { matches: query.includes("dark") };
        },
      },
      documentElement: {
        setAttribute(name: string, value: string): void {
          attributes.set(name, value);
        },
      },
    };

    const choice = app.applyInitialTheme(document);
    assert.equal(choice, "light");
    assert.equal(attributes.get("data-theme"), "light", "the stored claro wins over prefers-color-scheme");
  });
});
