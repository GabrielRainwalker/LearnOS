/**
 * S-207 — the chosen model sticks.
 *
 * The picker used to send `makeDefault: false` unless an off-by-default switch
 * was turned on, so every Pi restart brought the old default back. It also let
 * a model without a price be chosen silently. These tests drive the client-side
 * picker with the same tiny fake document the other web tests use.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  value: string;
  id: string;
  type: string;
  title: string;
  hidden: boolean;
  open: boolean;
  checked: boolean;
  disabled: boolean;
  children: FakeNode[];
  attrs: Record<string, string>;
  listeners: Map<string, (event?: unknown) => unknown>;
  append(...nodes: FakeNode[]): void;
  replaceChildren(...nodes: FakeNode[]): void;
  setAttribute(name: string, value: string): void;
  addEventListener(type: string, listener: (event?: unknown) => unknown): void;
}

interface FakeDocument {
  createElement(tag: string): FakeNode;
  defaultView?: { confirm(message: string): boolean };
}

interface CatalogProvider {
  id: string;
  label: string;
  keyConfigured: boolean;
  keyHint: string | null;
  env: string | null;
}

interface CatalogModel {
  provider: string;
  id: string;
  label: string;
  reasoning: boolean;
  input: string[];
  cost?: { input: number; output: number } | null;
}

interface CatalogView {
  providers: CatalogProvider[];
  models: CatalogModel[];
  current: { provider: string; id: string } | null;
  default: { provider: string; id: string } | null;
}

interface ModelChoice {
  provider: string;
  modelId: string;
  makeDefault: boolean;
}

interface ModelPicker {
  groups: { id: string; pricedProviders: string[] }[];
  apply(): Promise<unknown>;
}

interface ConfigModule {
  renderModelPicker(
    container: FakeNode,
    catalog: CatalogView,
    documentRef: FakeDocument,
    handlers?: {
      apply?: (choice: ModelChoice) => unknown;
      confirm?: (message: string) => boolean;
    },
  ): ModelPicker;
}

const CONFIG_URL = new URL("../../web/public/areas/config.js", import.meta.url).href;

function fakeNode(tag: string): FakeNode {
  return {
    tag,
    className: "",
    textContent: "",
    value: "",
    id: "",
    type: "",
    title: "",
    hidden: false,
    open: false,
    checked: false,
    disabled: false,
    children: [],
    attrs: {},
    listeners: new Map(),
    append(...nodes: FakeNode[]): void {
      this.children.push(...nodes);
    },
    replaceChildren(...nodes: FakeNode[]): void {
      this.children = nodes;
    },
    setAttribute(name: string, value: string): void {
      this.attrs[name] = value;
    },
    addEventListener(type: string, listener: (event?: unknown) => unknown): void {
      this.listeners.set(type, listener);
    },
  };
}

function fakeDocument(confirm?: (message: string) => boolean): FakeDocument {
  const doc: FakeDocument = {
    createElement(tag: string): FakeNode {
      return fakeNode(tag);
    },
  };
  if (confirm !== undefined) doc.defaultView = { confirm };
  return doc;
}

function findAll(root: FakeNode, predicate: (node: FakeNode) => boolean): FakeNode[] {
  const found: FakeNode[] = [];
  for (const child of root.children) {
    if (predicate(child)) found.push(child);
    found.push(...findAll(child, predicate));
  }
  return found;
}

function textOf(node: FakeNode): string {
  return [node.textContent, ...node.children.map(textOf)].filter((part) => part.length > 0).join("\n");
}

function provider(id: string, label: string): CatalogProvider {
  return { id, label, keyConfigured: true, keyHint: "…4417", env: `${id.toUpperCase()}_API_KEY` };
}

describe("S-207 — the chosen model sticks", () => {
  it("choosing a model always sends makeDefault true and has no default switch", async () => {
    const config = (await import(CONFIG_URL)) as ConfigModule;
    const catalog: CatalogView = {
      providers: [provider("moonshotai", "Moonshot AI")],
      models: [
        {
          provider: "moonshotai",
          id: "kimi-k3",
          label: "Kimi K3",
          reasoning: true,
          input: ["text", "image"],
          cost: { input: 3, output: 15 },
        },
      ],
      current: { provider: "moonshotai", id: "kimi-k3" },
      default: null,
    };
    const applied: ModelChoice[] = [];
    const container = fakeNode("#fragment");

    const picker = config.renderModelPicker(container, catalog, fakeDocument(), {
      apply: (choice) => {
        applied.push(choice);
      },
    });

    const switches = findAll(
      container,
      (node) => node.className.includes("model-default") || node.className.includes("switch"),
    );
    assert.deepEqual(switches, [], "the 'usar como padrão' switch is gone");
    assert.doesNotMatch(textOf(container), /usar como padrão/);

    await picker.apply();
    assert.deepEqual(applied, [{ provider: "moonshotai", modelId: "kimi-k3", makeDefault: true }]);
    assert.match(textOf(container), /modelo moonshotai\/kimi-k3 aplicado e salvo\./);
  });

  it("an unpriced model is confirmed before applying when no priced twin exists", async () => {
    const config = (await import(CONFIG_URL)) as ConfigModule;
    const catalog: CatalogView = {
      providers: [provider("moonshotai", "Moonshot AI")],
      models: [
        { provider: "moonshotai", id: "kimi-k3", label: "Kimi K3", reasoning: true, input: ["text"], cost: null },
      ],
      current: { provider: "moonshotai", id: "kimi-k3" },
      default: null,
    };
    const asks: string[] = [];
    const applied: ModelChoice[] = [];
    let allow = false;
    const container = fakeNode("#fragment");

    const picker = config.renderModelPicker(
      container,
      catalog,
      fakeDocument((message) => {
        asks.push(message);
        return allow;
      }),
      {
        apply: (choice) => {
          applied.push(choice);
        },
      },
    );

    await picker.apply();
    assert.deepEqual(asks, ["sem preço o orçamento não consegue limitar gastos; usar mesmo assim?"]);
    assert.deepEqual(applied, [], "Cancelar keeps the previous model");

    allow = true;
    await picker.apply();
    assert.deepEqual(applied, [{ provider: "moonshotai", modelId: "kimi-k3", makeDefault: true }]);
  });

  it("a priced twin of the same model id is preselected", async () => {
    const config = (await import(CONFIG_URL)) as ConfigModule;
    const catalog: CatalogView = {
      providers: [provider("moonshotai", "Moonshot AI"), provider("openrouter", "OpenRouter")],
      models: [
        { provider: "moonshotai", id: "kimi-k3", label: "Kimi K3", reasoning: true, input: ["text"], cost: null },
        {
          provider: "openrouter",
          id: "kimi-k3",
          label: "Kimi K3",
          reasoning: true,
          input: ["text"],
          cost: { input: 2, output: 8 },
        },
      ],
      current: { provider: "moonshotai", id: "kimi-k3" },
      default: null,
    };
    const applied: ModelChoice[] = [];
    const container = fakeNode("#fragment");

    const picker = config.renderModelPicker(container, catalog, fakeDocument(), {
      apply: (choice) => {
        applied.push(choice);
      },
    });

    assert.deepEqual(picker.groups[0]?.pricedProviders, ["openrouter"]);
    const current = findAll(container, (node) => node.className.includes("model-current"))[0];
    assert.ok(current, "the closed field is rendered");
    assert.match(current.textContent, /OpenRouter/, "the priced provider is the one shown");
    assert.match(textOf(container), /este tem preço; o orçamento funciona/);

    await picker.apply();
    assert.deepEqual(applied, [{ provider: "openrouter", modelId: "kimi-k3", makeDefault: true }]);
  });
});
