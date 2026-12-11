/**
 * S-179 — one row per provider in "Chaves de API".
 *
 * `moonshot` (from `models.json`) and `moonshotai` (built into Pi) authenticate
 * through the same `auth.json` id. The catalog merges them into one provider
 * row with both labels, and the model list still names the provider id of every
 * model, Kimi K3 included.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { mergeCatalog } from "../../web/config.ts";

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  value: string;
  checked: boolean;
  disabled: boolean;
  hidden: boolean;
  type: string;
  autocomplete: string;
  placeholder: string;
  name: string;
  title: string;
  children: FakeNode[];
  listeners: Map<string, (event?: unknown) => unknown>;
  append(...nodes: FakeNode[]): void;
  appendChild(child: FakeNode): void;
  replaceChildren(...nodes: FakeNode[]): void;
  addEventListener(type: string, listener: (event?: unknown) => unknown): void;
}

interface FakeDocument {
  createElement(tag: string): FakeNode;
}

interface ConfigPage {
  keys: Map<string, unknown>;
}

interface ConfigModule {
  renderConfigArea(
    config: unknown,
    body: FakeNode,
    documentRef: FakeDocument,
    handlers?: Record<string, unknown>,
  ): ConfigPage;
}

const CONFIG_URL = new URL("../../web/public/areas/config.js", import.meta.url).href;

function fakeNode(tag: string): FakeNode {
  return {
    tag,
    className: "",
    textContent: "",
    value: "",
    checked: false,
    disabled: false,
    hidden: false,
    type: "",
    autocomplete: "",
    placeholder: "",
    name: "",
    title: "",
    children: [],
    listeners: new Map(),
    append(...nodes: FakeNode[]): void {
      this.children.push(...nodes);
    },
    appendChild(child: FakeNode): void {
      this.children.push(child);
    },
    replaceChildren(...nodes: FakeNode[]): void {
      this.children = nodes;
    },
    addEventListener(type: string, listener: (event?: unknown) => unknown): void {
      this.listeners.set(type, listener);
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

function allNodes(node: FakeNode): FakeNode[] {
  return [node, ...node.children.flatMap(allNodes)];
}

function textOf(node: FakeNode): string {
  return [node.textContent, ...node.children.map(textOf)].filter((part) => part.length > 0).join("\n");
}

function providersWithOneAuthId() {
  return [
    {
      id: "moonshot",
      label: "Moonshot via models.json",
      keyConfigured: true,
      keyHint: "…4417",
      env: "MOONSHOT_API_KEY",
    },
    {
      id: "moonshotai",
      label: "Moonshot AI",
      keyConfigured: true,
      keyHint: "…4417",
      env: "MOONSHOT_API_KEY",
    },
  ];
}

describe("S-179 — provider rows", () => {
  it("two catalog providers with the same auth id render one row", async () => {
    const catalog = mergeCatalog(
      [{ provider: "moonshotai", id: "kimi-k3", name: "Kimi K3", reasoning: true, input: ["text", "image"] }],
      [],
      {
        providers: {
          moonshot: { name: "Moonshot via models.json", models: [{ id: "kimi-k3", name: "Kimi K3" }] },
        },
      },
    );

    assert.deepEqual(
      catalog.providers.map((provider) => provider.id),
      ["moonshot"],
      "the catalog keeps one row, keyed by the auth.json id",
    );
    assert.deepEqual(
      [...(catalog.providers[0]?.labels ?? [])].sort(),
      ["Moonshot AI", "Moonshot via models.json"],
      "both catalog labels are kept",
    );

    const config = (await import(CONFIG_URL)) as ConfigModule;
    const body = fakeNode("#fragment");
    const page = config.renderConfigArea(
      {
        providers: providersWithOneAuthId(),
        models: [
          {
            provider: "moonshotai",
            id: "kimi-k3",
            label: "Kimi K3",
            reasoning: true,
            input: ["text", "image"],
          },
        ],
        current: null,
        default: null,
        features: [],
      },
      body,
      fakeDocument(),
      {},
    );

    assert.equal(page.keys.size, 1, "one key row for both catalog ids");
    assert.ok(page.keys.has("moonshot"), "the row keeps the auth.json id");
    assert.equal(
      allNodes(body).filter((node) => node.className.split(/\s+/).includes("key-row")).length,
      1,
      "only one key row is painted",
    );

    const text = textOf(body);
    assert.match(text, /Moonshot via models.json/);
    assert.match(text, /Moonshot AI/);
    assert.match(text, /Kimi K3.*kimi-k3/s, "the model shows its id");
    assert.match(text, /kimi-k3.*moonshotai/s, "the model list names the provider id next to Kimi K3");
  });
});
