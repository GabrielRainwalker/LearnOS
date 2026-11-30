/**
 * S-132 — the web "Configuração" area.
 *
 * These tests are DOM-level in the same style as `tests/web/app.test.ts`: a
 * small fake document records the elements the page creates. Grouping and the
 * provider choice are pure client-side work over `GET /api/config/models`; the
 * key row must clear its password field after Salvar and only ever show the
 * masked hint. The page must never put the key in `localStorage`.
 *
 * Pi 1.5.2 `docs/message-types.md` describes the model entries as
 * `{ provider, model, input }`; `web/config.ts` normalises them to
 * `{ provider, id, label, reasoning, input }` for the catalog response.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

/** A fake user value; readable on purpose, never random-looking (S-131). */
const SENTINELA_FICTICIA = "valor-falso-de-teste-4417";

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
}

interface CatalogView {
  providers: CatalogProvider[];
  models: CatalogModel[];
  current: { provider: string; id: string } | null;
  default: { provider: string; id: string } | null;
}

interface ModelGroup {
  id: string;
  label: string;
  image: boolean;
  reasoning: boolean;
  providers: { provider: string; label: string }[];
}

interface ModelChoice {
  provider: string;
  modelId: string;
  makeDefault: boolean;
}

interface ModelPicker {
  groups: ModelGroup[];
  select(id: string): boolean;
  apply(): Promise<unknown>;
}

interface KeyRow {
  element: FakeNode;
  input: FakeNode;
  status: FakeNode;
  save(): Promise<unknown>;
  remove(): Promise<unknown>;
}

interface ConfigPage {
  model: ModelPicker;
  keys: Map<string, KeyRow>;
  toggles: Map<string, FakeNode>;
}

interface FeatureToggle {
  key: string;
  label: string;
  enabled: boolean;
}

interface AppModule {
  renderModelPicker(
    container: FakeNode,
    catalog: CatalogView,
    document: FakeDocument,
    handlers?: { apply?: (choice: ModelChoice) => unknown },
  ): ModelPicker;
  renderKeyRow(
    provider: CatalogProvider,
    handlers: { save?: (provider: string, value: string) => unknown; remove?: (provider: string) => unknown },
    document: FakeDocument,
  ): KeyRow;
  renderConfigArea(
    config: CatalogView & { features: FeatureToggle[] },
    body: FakeNode,
    document: FakeDocument,
    handlers?: {
      key?: { save?: (provider: string, value: string) => unknown; remove?: (provider: string) => unknown };
    },
  ): ConfigPage;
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
  return { id, label, keyConfigured: false, keyHint: null, env: `${id.toUpperCase()}_API_KEY` };
}

describe("S-132 — Configuração", () => {
  it("the model picker groups the same model id and asks for the provider when there are several", async () => {
    const app = await loadApp();
    const catalog: CatalogView = {
      providers: [provider("moonshot", "Moonshot AI"), provider("openrouter", "OpenRouter")],
      models: [
        { provider: "moonshot", id: "kimi-k3", label: "Kimi K3", reasoning: true, input: ["text", "image"] },
        { provider: "openrouter", id: "kimi-k3", label: "Kimi K3 via OpenRouter", reasoning: true, input: ["text"] },
        { provider: "moonshot", id: "kimi-k2", label: "Kimi K2", reasoning: true, input: ["text"] },
      ],
      current: { provider: "moonshot", id: "kimi-k3" },
      default: null,
    };
    const applied: ModelChoice[] = [];
    const container = fakeNode("#fragment");

    const picker = app.renderModelPicker(container, catalog, fakeDocument(), {
      apply: (choice) => {
        applied.push(choice);
      },
    });

    assert.equal(picker.groups.length, 2, "one group per model id, never one per provider");
    const kimi = picker.groups.find((group) => group.id === "kimi-k3");
    assert.ok(kimi, "the model offered by two providers is grouped");
    assert.deepEqual(
      kimi.providers.map((entry) => entry.provider),
      ["moonshot", "openrouter"],
    );
    assert.equal(kimi.image, true, "one provider reads images, so the group carries the tag");

    const providerSelects = findAll(container, (node) => node.className === "model-provider");
    assert.equal(providerSelects.length, 1, "only the model with two providers asks for a provider");
    assert.deepEqual(
      providerSelects[0]?.children.map((option) => option.value),
      ["moonshot", "openrouter"],
    );
    assert.match(textOf(container), /lê imagem/);
    assert.equal(textOf(container).match(/kimi-k3/g)?.length, 1, "the id appears once in the grouped list");

    picker.select("kimi-k3");
    const select = providerSelects[0];
    assert.ok(select);
    select.value = "openrouter";
    await picker.apply();
    assert.deepEqual(applied, [{ provider: "openrouter", modelId: "kimi-k3", makeDefault: false }]);
  });

  it("saving a key clears the field and shows only the hint", async () => {
    const app = await loadApp();
    const row = app.renderKeyRow(
      provider("moonshot", "Moonshot AI"),
      {
        save: async () => ({ keyHint: "…4417" }),
        remove: async () => ({ ok: true }),
      },
      fakeDocument(),
    );

    assert.equal(row.input.type, "password");
    assert.equal(row.input.autocomplete, "off");
    assert.equal(row.status.textContent, "não configurada");

    row.input.value = SENTINELA_FICTICIA;
    await row.save();

    assert.equal(row.input.value, "", "the password field is cleared after Salvar");
    assert.equal(row.status.textContent, "configurada · …4417", "only the masked hint is shown");
    assert.ok(!textOf(row.element).includes(SENTINELA_FICTICIA), "the saved value never comes back to the page");
  });

  it("the key is never written to localStorage", async () => {
    const app = await loadApp();
    const writes: { name: string; value: string }[] = [];
    const globals = globalThis as unknown as Record<string, unknown>;
    const previous = globals["localStorage"];
    globals["localStorage"] = {
      getItem: (): null => null,
      setItem: (name: string, value: string): void => {
        writes.push({ name, value });
      },
      removeItem: (): void => undefined,
    };

    try {
      const page = app.renderConfigArea(
        {
          providers: [provider("moonshot", "Moonshot AI")],
          models: [],
          current: null,
          default: null,
          features: [],
        },
        fakeNode("#fragment"),
        fakeDocument(),
        {
          key: {
            save: async () => ({ keyHint: "…4417" }),
            remove: async () => ({ ok: true }),
          },
        },
      );
      const row = page.keys.get("moonshot");
      assert.ok(row, "one key row per provider");
      row.input.value = SENTINELA_FICTICIA;
      await row.save();

      assert.deepEqual(writes, [], "the page never stores anything, least of all the key");
    } finally {
      if (previous === undefined) delete globals["localStorage"];
      else globals["localStorage"] = previous;
    }
  });
});
