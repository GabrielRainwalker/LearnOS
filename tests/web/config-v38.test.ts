/**
 * S-260 — Configurações (1/2): one section at a time, the model picker as a
 * grouped listbox, aligned key rows and technical text inside Detalhes
 * técnicos.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  value: string;
  checked: boolean;
  disabled: boolean;
  hidden: boolean;
  open: boolean;
  type: string;
  min: string;
  step: string;
  placeholder: string;
  name: string;
  id: string;
  title: string;
  href: string;
  attrs: Record<string, string>;
  children: FakeNode[];
  parent: FakeNode | null;
  listeners: Record<string, ((event?: unknown) => unknown)[]>;
  append(...nodes: FakeNode[]): void;
  appendChild(child: FakeNode): void;
  replaceChildren(...nodes: FakeNode[]): void;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  removeAttribute(name: string): void;
  addEventListener(type: string, listener: (event?: unknown) => unknown): void;
  removeEventListener(type: string, listener: (event?: unknown) => unknown): void;
  dispatch(type: string, event?: unknown): void;
  remove(): void;
  focus(): void;
  scrollIntoView(): void;
  contains(node: FakeNode): boolean;
}

interface FakeStorage {
  getItem(name: string): string | null;
  setItem(name: string, value: string): void;
  removeItem(name: string): void;
}

interface FakeDocument {
  createElement(tag: string): FakeNode;
  addEventListener(type: string, listener: (event?: unknown) => unknown): void;
  removeEventListener(type: string, listener: (event?: unknown) => unknown): void;
  defaultView?: {
    location: { hash: string };
    localStorage?: FakeStorage;
    navigator?: { clipboard?: { writeText(value: string): unknown } };
    confirm?: (message: string) => boolean;
  };
}

interface ConfigModule {
  renderConfigArea(config: unknown, body: FakeNode, documentRef: FakeDocument, handlers?: unknown): unknown;
}

const CONFIG_URL = new URL("../../web/public/areas/config.js", import.meta.url).href;
const CONFIG_CSS = new URL("../../web/public/areas/config.css", import.meta.url);

let cached: Promise<ConfigModule> | null = null;
function loadConfig(): Promise<ConfigModule> {
  if (cached === null) cached = import(CONFIG_URL) as Promise<ConfigModule>;
  return cached;
}

function fakeNode(tag: string): FakeNode {
  const node: FakeNode = {
    tag,
    className: "",
    textContent: "",
    value: "",
    checked: false,
    disabled: false,
    hidden: false,
    open: false,
    type: "",
    min: "",
    step: "",
    placeholder: "",
    name: "",
    id: "",
    title: "",
    href: "",
    attrs: {},
    children: [],
    parent: null,
    listeners: {},
    append(...nodes: FakeNode[]): void {
      for (const child of nodes) {
        child.parent = node;
        node.children.push(child);
      }
    },
    appendChild(child: FakeNode): void {
      node.append(child);
    },
    replaceChildren(...nodes: FakeNode[]): void {
      for (const child of node.children) child.parent = null;
      node.children = [];
      node.append(...nodes);
    },
    setAttribute(name: string, value: string): void {
      node.attrs[name] = String(value);
    },
    getAttribute(name: string): string | null {
      return node.attrs[name] ?? null;
    },
    removeAttribute(name: string): void {
      delete node.attrs[name];
    },
    addEventListener(type: string, listener: (event?: unknown) => unknown): void {
      const list = node.listeners[type] ?? [];
      list.push(listener);
      node.listeners[type] = list;
    },
    removeEventListener(type: string, listener: (event?: unknown) => unknown): void {
      const list = node.listeners[type] ?? [];
      node.listeners[type] = list.filter((entry) => entry !== listener);
    },
    dispatch(type: string, event?: unknown): void {
      for (const listener of [...(node.listeners[type] ?? [])]) {
        listener(event ?? { preventDefault: () => undefined });
      }
    },
    remove(): void {
      if (node.parent === null) return;
      const index = node.parent.children.indexOf(node);
      if (index >= 0) node.parent.children.splice(index, 1);
      node.parent = null;
    },
    focus(): void {
      // The fake document has no focus.
    },
    scrollIntoView(): void {
      // The fake document has no layout.
    },
    contains(candidate: FakeNode): boolean {
      if (candidate === node) return true;
      return node.children.some((child) => child.contains(candidate));
    },
  };
  return node;
}

function memoryStorage(initial: Record<string, string> = {}): FakeStorage & { values: Map<string, string> } {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (name: string) => values.get(name) ?? null,
    setItem: (name: string, value: string) => {
      values.set(name, String(value));
    },
    removeItem: (name: string) => {
      values.delete(name);
    },
  };
}

function fakeDocument(hash = "#/config", options: { storage?: FakeStorage; withStorage?: boolean } = {}): FakeDocument {
  const doc: FakeDocument = {
    createElement: (tag: string) => fakeNode(tag),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    defaultView: {
      location: { hash },
      navigator: { clipboard: { writeText: async () => undefined } },
      confirm: () => true,
    },
  };
  if (options.storage !== undefined || options.withStorage === true) {
    doc.defaultView!.localStorage = options.storage ?? memoryStorage();
  }
  return doc;
}

function allNodes(root: FakeNode): FakeNode[] {
  return [root, ...root.children.flatMap(allNodes)];
}

function hasClass(node: FakeNode, className: string): boolean {
  return node.className.split(/\s+/u).includes(className);
}

function byClass(root: FakeNode, className: string): FakeNode[] {
  return allNodes(root).filter((node) => hasClass(node, className));
}

function byTag(root: FakeNode, tag: string): FakeNode[] {
  return allNodes(root).filter((node) => node.tag === tag);
}

function textOf(node: FakeNode): string {
  return [node.textContent, ...node.children.map(textOf)].filter((part) => part.length > 0).join(" ");
}

function buttonByText(root: FakeNode, label: string): FakeNode {
  const found = allNodes(root).find((node) => node.tag === "button" && node.textContent.trim() === label);
  assert.ok(found !== undefined, `missing button '${label}'`);
  return found;
}

function provider(id: string, label: string, keyConfigured = true, extra: Record<string, unknown> = {}) {
  return {
    id,
    label,
    labels: [label],
    keyConfigured,
    keyHint: keyConfigured ? "…qpRl" : null,
    env: `${id.toUpperCase().replaceAll("-", "_")}_API_KEY`,
    ...extra,
  };
}

function configFixture(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    providers: [
      provider("moonshotai", "Moonshot AI", true),
      provider("opencode-go", "OpenCode Go", false),
      provider("openai", "OpenAI", false),
    ],
    models: [
      {
        provider: "moonshotai",
        id: "kimi-k3",
        label: "Kimi K3",
        reasoning: true,
        input: ["text", "image"],
        cost: { input: 3, output: 15 },
      },
      {
        provider: "opencode-go",
        id: "glm-5",
        label: "GLM 5",
        reasoning: false,
        input: ["text"],
        cost: { input: 1, output: 2 },
      },
    ],
    current: { provider: "moonshotai", id: "kimi-k3" },
    default: { provider: "moonshotai", id: "kimi-k3" },
    features: [],
    routine: { timeZone: "UTC", weeklyMinutes: 0, days: [], exceptions: [], actions: [] },
    reminders: {
      path: "learning-os.ics",
      settings: { icsAuto: false },
      status: "reescrita automática: desligada",
      actions: [],
    },
    backups: { folder: "/tmp/dados", last: null, records: [], actions: [] },
    sync: {
      deviceName: "este computador",
      folder: "",
      autoExport: false,
      lastSync: null,
      status: "no_folder",
      statusText: "pasta de sync não configurada",
      conflict: null,
      error: null,
      actions: [],
    },
    budget: {
      limits: { sessionUsd: 0.5, monthUsd: 10 },
      defaults: { sessionUsd: 0.5, monthUsd: 10 },
      usage: { sessionUsd: 0, dayUsd: 0, monthUsd: 0 },
      actions: [],
    },
    profiles: {
      active: "gabriel",
      profiles: [{ name: "gabriel", active: true }],
      actions: [],
    },
    theme: "light",
    sobre: {
      version: "3.8.0",
      commit: "abc1234",
      dataFolder: "/tmp/dados",
      piVersion: "1.5.2",
      nodeVersion: "v22.13.0",
      links: [],
    },
    modelsJson: {
      path: "/tmp/agent/models.json",
      providers: ["opencode-go", "openai"],
      issues: [],
    },
    ...overrides,
  };
}

function activeSection(body: FakeNode): FakeNode {
  const active = byClass(body, "config-section--active");
  assert.equal(active.length, 1, "exactly one section is active");
  return active[0]!;
}

function visibleSectionCount(body: FakeNode): number {
  return byClass(body, "config-section").filter((section) => section.hidden !== true).length;
}

function channelText(section: FakeNode, skip: (node: FakeNode) => boolean): string {
  const parts: string[] = [];
  const visit = (node: FakeNode): void => {
    if (skip(node)) return;
    if (node.textContent.length > 0) parts.push(node.textContent);
    for (const child of node.children) visit(child);
  };
  visit(section);
  return parts.join(" ");
}

describe("S-260 — Configurações V3.8", () => {
  it("#/config shows one section at a time and the menu marks it", async () => {
    const config = await loadConfig();
    const body = fakeNode("div");
    const documentRef = fakeDocument("#/config", { withStorage: true });
    config.renderConfigArea(configFixture(), body, documentRef);

    assert.equal(visibleSectionCount(body), 1, "only one section is visible at a time");
    const active = activeSection(body);
    assert.equal(active.id, "config-modelo");
    assert.equal(byTag(active, "h2")[0]?.textContent, "Modelo e chaves");
    const modeloLink = allNodes(body).find(
      (node) => node.tag === "a" && node.href === "#/config/modelo" && hasClass(node, "config-nav__link"),
    );
    assert.ok(modeloLink);
    assert.equal(modeloLink.getAttribute("aria-current"), "true");
    for (const section of byClass(body, "config-section")) {
      if (section === active) continue;
      assert.equal(section.hidden, true, `${section.id} is hidden`);
      assert.notEqual(section.getAttribute("hidden"), null);
    }

    const backupLink = allNodes(body).find(
      (node) => node.tag === "a" && node.href === "#/config/backup" && hasClass(node, "config-nav__link"),
    );
    assert.ok(backupLink);
    backupLink.dispatch("click", { preventDefault: () => undefined });
    assert.equal(documentRef.defaultView?.location.hash, "#/config/backup");
    assert.equal(visibleSectionCount(body), 1);
    assert.equal(activeSection(body).id, "config-backup");
    assert.equal(backupLink.getAttribute("aria-current"), "true");
    assert.equal(modeloLink.getAttribute("aria-current"), null);

    const css = readFileSync(CONFIG_CSS, "utf8");
    assert.match(css, /\.config-content\s*\{[^}]*max-width:\s*760px/s, "the section column is at most 760 px wide");
    assert.match(css, /\.config-section\[hidden\]\s*\{[^}]*display:\s*none/s);
  });

  it("the menu shows the current value under each section label", async () => {
    const config = await loadConfig();
    const now = new Date().toISOString();
    const body = fakeNode("div");
    config.renderConfigArea(
      configFixture({
        backups: {
          folder: "/tmp/dados",
          last: {
            backupId: "manual",
            kind: "learner",
            file: "/tmp/manual.sqlite",
            sha256: "0".repeat(64),
            bytes: 4096,
            createdAt: now,
            reason: "manual",
          },
          records: [],
          actions: [],
        },
      }),
      body,
      fakeDocument("#/config"),
    );

    const items = byClass(body, "config-nav__item");
    assert.equal(items.length, 9, "one menu item per section");
    const values = new Map<string, string>();
    for (const item of items) {
      const label = byClass(item, "config-nav__link")[0];
      const value = byClass(item, "config-nav__value")[0];
      assert.ok(label, "each menu item has a label");
      assert.ok(value, "each menu item has a small current value under the label");
      assert.deepEqual(
        item.children.slice(0, 2).map((child) => child.className),
        [label.className, value.className],
        "the value sits under the label",
      );
      values.set(label.textContent, value.textContent);
    }
    assert.equal(values.get("Modelo e chaves"), "Kimi K3");
    assert.equal(values.get("Rotina"), "não definida");
    assert.match(values.get("Backup") ?? "", /^último: hoje, \d{2}:\d{2}$/);
    for (const [label, value] of values) {
      assert.ok(value.trim().length > 0, `${label} has a current value`);
    }
  });

  it("old section hashes and aliases open the right section", async () => {
    const config = await loadConfig();
    const expected: [string, string][] = [
      ["#/config/dados-e-backups", "config-backup"],
      ["#/config/backups", "config-backup"],
      ["#/config/modelo-e-chaves", "config-modelo"],
      ["#/config/chaves", "config-modelo"],
    ];
    for (const [hash, sectionId] of expected) {
      const body = fakeNode("div");
      config.renderConfigArea(configFixture(), body, fakeDocument(hash));
      assert.equal(activeSection(body).id, sectionId, `${hash} opens ${sectionId}`);
      assert.equal(visibleSectionCount(body), 1);
    }

    const storage = memoryStorage();
    const first = fakeNode("div");
    config.renderConfigArea(configFixture(), first, fakeDocument("#/config/rotina", { storage }));
    const second = fakeNode("div");
    config.renderConfigArea(configFixture(), second, fakeDocument("#/config", { storage }));
    assert.equal(activeSection(second).id, "config-rotina", "#/config opens the last section viewed");
    assert.equal(visibleSectionCount(second), 1);

    const failingDocument = fakeDocument("#/config");
    Object.defineProperty(failingDocument.defaultView!.location, "hash", { value: "#/config", writable: true });
    failingDocument.defaultView!.localStorage = {
      getItem: () => {
        throw new Error("storage blocked");
      },
      setItem: () => {
        throw new Error("storage blocked");
      },
      removeItem: () => undefined,
    };
    const fallback = fakeNode("div");
    assert.doesNotThrow(() => config.renderConfigArea(configFixture(), fallback, failingDocument));
    assert.equal(activeSection(fallback).id, "config-modelo");
  });

  it("the model picker is a grouped listbox without model ids", async () => {
    const config = await loadConfig();
    const body = fakeNode("div");
    config.renderConfigArea(
      configFixture({
        providers: [
          provider("moonshotai", "Moonshot AI", true),
          provider("openai", "OpenAI", true),
          provider("opencode-go", "OpenCode Go", false),
        ],
        models: [
          {
            provider: "moonshotai",
            id: "kimi-k3",
            label: "Kimi K3",
            reasoning: true,
            input: ["text", "image"],
            cost: { input: 3, output: 15 },
          },
          {
            provider: "openai",
            id: "gpt-5",
            label: "GPT 5",
            reasoning: true,
            input: ["text"],
            cost: null,
          },
          {
            provider: "opencode-go",
            id: "glm-5",
            label: "GLM 5",
            reasoning: false,
            input: ["text"],
            cost: { input: 1, output: 2 },
          },
        ],
        current: { provider: "moonshotai", id: "kimi-k3" },
        default: { provider: "moonshotai", id: "kimi-k3" },
      }),
      body,
      fakeDocument("#/config/modelo"),
    );

    const modelBody = byClass(body, "config-model")[0];
    assert.ok(modelBody);
    const listbox = byClass(modelBody, "listbox")[0];
    assert.ok(listbox, "the model picker uses the S-257 listbox");
    assert.equal(byTag(modelBody, "select").length, 0, "no native select remains in the model picker");
    const trigger = byClass(listbox, "listbox__button")[0];
    assert.ok(trigger);
    assert.equal(trigger.getAttribute("aria-haspopup"), "listbox");
    const panel = byClass(listbox, "listbox__panel")[0];
    assert.ok(panel);
    assert.equal(panel.getAttribute("role"), "listbox");
    assert.equal(panel.hidden, true);
    trigger.dispatch("click");
    assert.equal(panel.hidden, false);

    const headings = byClass(panel, "listbox__group-title").map((node) => node.textContent);
    assert.deepEqual(headings, ["Moonshot AI", "OpenAI", "OpenCode Go"]);
    const options = allNodes(panel).filter((node) => node.tag === "button" && node.getAttribute("role") === "option");
    assert.equal(options.length, 3);
    const kimi = options.find((option) => textOf(option).includes("Kimi K3"));
    assert.ok(kimi);
    const kimiDetail = byClass(kimi, "listbox__option-detail")[0];
    assert.equal(kimiDetail?.textContent, "lê imagens · US$ 3,00 entrada · US$ 15,00 saída por milhão de tokens");
    const gpt = options.find((option) => textOf(option).includes("GPT 5"));
    assert.ok(gpt);
    assert.equal(byClass(gpt, "listbox__option-detail")[0]?.textContent, "sem preço informado");
    const listboxText = textOf(listbox);
    assert.doesNotMatch(listboxText, /kimi-k3/u, "the model id is not shown");
    assert.doesNotMatch(listboxText, /gpt-5/u, "the model id is not shown");
    assert.doesNotMatch(listboxText, /moonshotai\/kimi-k3/u);
  });

  it("a model whose provider has no key is disabled with sem chave", async () => {
    const config = await loadConfig();
    const body = fakeNode("div");
    config.renderConfigArea(configFixture(), body, fakeDocument("#/config/modelo"));
    const modelBody = byClass(body, "config-model")[0];
    assert.ok(modelBody);
    const listbox = byClass(modelBody, "listbox")[0];
    assert.ok(listbox);
    const trigger = byClass(listbox, "listbox__button")[0];
    assert.ok(trigger);
    const initialLabel = trigger.textContent;
    const panel = byClass(listbox, "listbox__panel")[0];
    assert.ok(panel);
    const options = allNodes(panel).filter((node) => node.tag === "button" && node.getAttribute("role") === "option");
    const glm = options.find((option) => textOf(option).includes("GLM 5"));
    assert.ok(glm);
    assert.equal(glm.disabled, true);
    assert.equal(glm.getAttribute("aria-disabled"), "true");
    assert.equal(byClass(glm, "listbox__option-detail")[0]?.textContent, "sem chave");
    assert.doesNotMatch(textOf(glm), /glm-5/u, "the model id is not shown");
    const kimi = options.find((option) => textOf(option).includes("Kimi K3"));
    assert.ok(kimi);
    assert.equal(kimi.disabled, false);
    glm.dispatch("click");
    assert.match(trigger.textContent, /Kimi K3/);
    assert.doesNotMatch(trigger.textContent, /GLM 5/);
    assert.equal(trigger.textContent, initialLabel);
  });

  it("a key row has the name, a status chip, the ending, Testar and a Mais ações menu in one action row", async () => {
    const config = await loadConfig();
    const body = fakeNode("div");
    config.renderConfigArea(
      configFixture({
        providers: [
          provider("moonshotai", "Moonshot AI", true),
          provider("opencode-go", "OpenCode Go", false),
          provider("openai", "OpenAI", false),
        ],
      }),
      body,
      fakeDocument("#/config/modelo"),
      {
        key: {
          test: async () => ({ status: "ok" }),
        },
      },
    );

    const rows = byClass(body, "config-key-row").filter((row) => textOf(row).includes("Moonshot AI"));
    assert.equal(rows.length, 1);
    const row = rows[0]!;
    assert.ok(hasClass(row, "action-row"), "the key row is one actionRow");
    assert.equal(byClass(row, "action-row__title")[0]?.textContent, "Moonshot AI");

    const chip = byClass(row, "status-chip")[0];
    assert.ok(chip, "the row has a statusChip");
    assert.ok(hasClass(chip, "status-chip--muted"));
    assert.equal(byClass(chip, "status-chip__label")[0]?.textContent, "Não testada");
    assert.equal(byClass(row, "key-ending")[0]?.textContent, "termina em qpRl");

    const actions = byClass(row, "action-row__actions")[0];
    assert.ok(actions, "the actions sit in the action row's actions container");
    const testButton = buttonByText(actions, "Testar");
    assert.ok(hasClass(testButton, "btn--primary"), "Testar is the primary action when the check exists");
    const menu = byClass(actions, "overflow-menu")[0];
    assert.ok(menu, "the row has a Mais ações menu");
    assert.equal(byClass(menu, "overflow-menu__trigger")[0]?.getAttribute("aria-label"), "Mais ações");
    const menuItems = allNodes(menu).filter((node) => node.getAttribute("role") === "menuitem");
    assert.deepEqual(
      menuItems.map((item) => item.textContent),
      ["Trocar chave", "Remover chave"],
    );
    assert.equal(byClass(row, "action-row__actions").length, 1, "everything is in the one action row");

    testButton.dispatch("click");
    await Promise.resolve();
    await Promise.resolve();
    const nextChip = byClass(row, "status-chip")[0];
    assert.ok(hasClass(nextChip!, "status-chip--ok"));
    assert.equal(byClass(nextChip!, "status-chip__label")[0]?.textContent, "Funcionando");

    const otherButton = buttonByText(body, "Adicionar chave de outro provedor");
    otherButton.dispatch("click");
    const picker = byClass(body, "key-add-picker")[0];
    assert.ok(picker, "the other providers open from the one action");
    assert.ok(
      byClass(picker, "listbox__option-label").some((node) => node.textContent === "OpenCode Go"),
      "the providers without a key are available from the other-providers listbox",
    );
  });

  it("the new-key field appears only after Trocar chave", async () => {
    const config = await loadConfig();
    const body = fakeNode("div");
    config.renderConfigArea(configFixture(), body, fakeDocument("#/config/modelo"));
    const row = byClass(body, "config-key-row").find((candidate) => textOf(candidate).includes("Moonshot AI"));
    assert.ok(row);
    const editorRow = byClass(row, "key-editor-row")[0];
    assert.ok(editorRow);
    const input = byTag(editorRow, "input")[0];
    assert.ok(input);
    assert.equal(input.type, "password");
    assert.equal(byTag(editorRow, "label")[0]?.textContent, "Nova chave");
    assert.equal(editorRow.hidden, true, "the field is not shown before Trocar chave");
    assert.equal(input.hidden, true);

    const trigger = byClass(row, "overflow-menu__trigger")[0];
    assert.ok(trigger);
    trigger.dispatch("click");
    const change = buttonByText(row, "Trocar chave");
    change.dispatch("click");
    assert.equal(editorRow.hidden, false, "Trocar chave opens the inline row");
    assert.equal(input.hidden, false);
    assert.ok(buttonByText(editorRow, "Salvar"));
    const cancel = buttonByText(editorRow, "Cancelar");
    cancel.dispatch("click");
    assert.equal(editorRow.hidden, true, "Cancelar hides the inline row");

    const trocar = buttonByText(row, "Trocar");
    assert.ok(hasClass(trocar, "btn--primary"), "Trocar is primary when no check exists");
    trocar.dispatch("click");
    assert.equal(editorRow.hidden, false);
    assert.equal(input.hidden, false);
  });

  it("each provider without a key has its own row and Adicionar chave appears once per provider", async () => {
    const config = await loadConfig();
    const body = fakeNode("div");
    config.renderConfigArea(configFixture(), body, fakeDocument("#/config/modelo"));

    const rows = byClass(body, "config-key-row");
    assert.equal(rows.length, 1, "the keyed provider is the only key row");
    assert.ok(textOf(rows[0]!).includes("Moonshot AI"));
    const addButtons = allNodes(body).filter(
      (node) => node.tag === "button" && node.textContent.trim() === "Adicionar chave",
    );
    assert.equal(addButtons.length, 0, "providers without a key are no longer rows of their own");
    const other = buttonByText(body, "Adicionar chave de outro provedor");
    assert.ok(hasClass(other, "btn--secondary"));
    assert.equal(
      allNodes(body).filter(
        (node) => node.tag === "button" && node.textContent.trim() === "Adicionar chave de outro provedor",
      ).length,
      1,
    );
    other.dispatch("click");
    const picker = byClass(body, "key-add-picker")[0];
    assert.ok(picker);
    assert.deepEqual(
      byClass(picker, "listbox__option-label").map((node) => node.textContent),
      ["OpenAI", "OpenCode Go"],
      "every provider without a key is listed once, sorted by name",
    );
  });

  it("models.json and auth.json are only mentioned inside Detalhes técnicos", async () => {
    const config = await loadConfig();
    const body = fakeNode("div");
    config.renderConfigArea(
      configFixture({
        modelsJson: {
          path: "/tmp/agent/models.json",
          providers: ["opencode-go", "openai"],
          issues: [
            {
              kind: "invalid_json",
              text: "o arquivo models.json tem um erro na linha 4, coluna 5",
              line: 4,
              column: 5,
              provider: null,
              env: null,
            },
            {
              kind: "missing_provider",
              text: "o provedor openai está no models.json mas o Pi não o listou",
              line: null,
              column: null,
              provider: "openai",
              env: "OPENAI_API_KEY",
            },
          ],
        },
      }),
      body,
      fakeDocument("#/config/modelo"),
    );

    const details = byTag(body, "details").filter((node) =>
      byTag(node, "summary").some((summary) => summary.textContent === "Detalhes técnicos"),
    );
    const disclosure = details.find((node) => textOf(node).includes("models.json"));
    assert.ok(disclosure, "the model technical details disclosure exists");
    assert.equal(disclosure.open, false, "the disclosure starts closed");
    assert.match(textOf(disclosure), /models\.json/u);
    assert.match(textOf(disclosure), /auth\.json/u);
    assert.equal(byClass(disclosure, "models-json-card").length, 1, "the models.json check card lives inside it");

    const outside = channelText(body, (node) => node === disclosure || node.parent === disclosure);
    assert.doesNotMatch(outside, /models\.json/u, "models.json is not mentioned outside Detalhes técnicos");
    assert.doesNotMatch(outside, /auth\.json/u, "auth.json is not mentioned outside Detalhes técnicos");
    assert.match(
      outside,
      /A chave fica só neste computador e nunca é mostrada de novo\./u,
      "the plain key sentence stays visible",
    );
  });
});
