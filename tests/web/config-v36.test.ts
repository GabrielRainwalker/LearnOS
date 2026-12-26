/**
 * S-228 — Configurações V3.7: sections with anchors, prices carried through
 * the catalog, providers without a key as a quiet line, Sobre and the compact
 * routine day.
 *
 * The area module is a plain ES module driven with the same small fake
 * document the other web tests use. The view helper is imported directly for
 * the Sobre payload (version, commit, data folder, Pi and Node).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { mergeCatalog } from "../../web/config.ts";
import { configSobreView } from "../../web/views/config.ts";
import { assertDesignRules } from "./helpers/design-rules.ts";

interface FakeNode {
  tag: string;
  className: string;
  textContent: string;
  value: string;
  checked: boolean;
  disabled: boolean;
  hidden: boolean;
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
  dispatch(type: string, event?: unknown): void;
  remove(): void;
  scrollIntoView(): void;
}

interface FakeDocument {
  createElement(tag: string): FakeNode;
  defaultView?: {
    location: { hash: string };
    navigator?: { clipboard?: { writeText(value: string): unknown } };
    confirm?: (message: string) => boolean;
  };
}

interface ConfigModule {
  CONFIG_SECTIONS: { id: string; label: string }[];
  renderRoutineSection(view: unknown, container: FakeNode, documentRef: FakeDocument, handlers?: unknown): unknown;
  renderConfigArea(config: unknown, body: FakeNode, documentRef: FakeDocument, handlers?: unknown): unknown;
  renderSobreSection(view: unknown, container: FakeNode, documentRef: FakeDocument, handlers?: unknown): unknown;
}

const CONFIG_URL = new URL("../../web/public/areas/config.js", import.meta.url).href;
const CONFIG_CSS = new URL("../../web/public/areas/config.css", import.meta.url);
const APP_CSS = new URL("../../web/public/app.css", import.meta.url);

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
    dispatch(type: string, event?: unknown): void {
      for (const listener of node.listeners[type] ?? []) listener(event);
    },
    remove(): void {
      if (node.parent === null) return;
      const index = node.parent.children.indexOf(node);
      if (index >= 0) node.parent.children.splice(index, 1);
      node.parent = null;
    },
    scrollIntoView(): void {
      // The fake document has no layout.
    },
  };
  return node;
}

function fakeDocument(hash = "#/config"): FakeDocument {
  return {
    createElement(tag: string): FakeNode {
      return fakeNode(tag);
    },
    defaultView: {
      location: { hash },
      navigator: { clipboard: { writeText: async () => undefined } },
      confirm: () => true,
    },
  };
}

function allNodes(root: FakeNode): FakeNode[] {
  return [root, ...root.children.flatMap(allNodes)];
}

function byClass(root: FakeNode, className: string): FakeNode[] {
  return allNodes(root).filter((node) => node.className.split(/\s+/).includes(className));
}

function textOf(node: FakeNode): string {
  return [node.textContent, ...node.children.map(textOf)].filter((part) => part.length > 0).join(" ");
}

function buttonByText(root: FakeNode, label: string): FakeNode {
  const found = allNodes(root).find((node) => node.tag === "button" && node.textContent.trim() === label);
  assert.ok(found !== undefined, `missing button '${label}'`);
  return found;
}

function provider(id: string, label: string, keyConfigured = false) {
  return {
    id,
    label,
    keyConfigured,
    keyHint: keyConfigured ? "…4417" : null,
    env: `${id.toUpperCase().replaceAll("-", "_")}_API_KEY`,
  };
}

function configFixture(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    providers: [
      provider("moonshot", "Moonshot AI", true),
      provider("opencode-go", "OpenCode Go"),
      provider("openai", "OpenAI"),
    ],
    models: [
      {
        provider: "moonshot",
        id: "kimi-k3",
        label: "Kimi K3",
        reasoning: true,
        input: ["text", "image"],
        cost: { input: 3, output: 15 },
      },
    ],
    current: { provider: "moonshot", id: "kimi-k3" },
    default: { provider: "moonshot", id: "kimi-k3" },
    features: [{ key: "feature.videoOnDemand", label: "Vídeo sob demanda", enabled: false }],
    routine: {
      area: "config.rotina",
      timeZone: "UTC",
      weeklyMinutes: 60,
      days: [
        {
          weekday: 1,
          key: "seg",
          label: "segunda",
          minutes: 60,
          slots: [{ start: "19:00", end: "20:00" }],
          start: "19:00",
          end: "20:00",
          text: "19:00–20:00",
        },
        { weekday: 2, key: "ter", label: "terça", minutes: 0, slots: [], start: null, end: null, text: "—" },
      ],
      exceptions: [],
      actions: [],
    },
    reminders: {
      path: "learning-os.ics",
      settings: { icsAuto: false },
      status: "reescrita automática: desligada",
      actions: [],
    },
    backups: {
      area: "config.backups",
      folder: "/home/gabriel/LearningOS",
      last: null,
      records: [
        {
          backupId: "manual",
          kind: "learner",
          file: "/home/gabriel/LearningOS/backups/manual.sqlite",
          sha256: "0".repeat(64),
          bytes: 4096,
          createdAt: "2026-12-10T12:00:00.000Z",
          reason: "manual",
        },
      ],
      actions: [],
    },
    sync: {
      area: "config.sync",
      deviceName: "PC do Gabriel",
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
      area: "config.orcamento",
      limits: { sessionUsd: 0.5, monthUsd: 10 },
      defaults: { sessionUsd: 0.5, monthUsd: 10 },
      usage: { sessionUsd: 0.25, dayUsd: 1.1, monthUsd: 4.3 },
      actions: [],
    },
    profiles: {
      area: "config.perfis",
      active: "gabriel",
      profiles: [
        { name: "default", active: false },
        { name: "gabriel", active: true },
      ],
      actions: [],
    },
    theme: "light",
    sobre: {
      version: "3.6.0-dev",
      commit: "abc1234def5678",
      dataFolder: "/home/gabriel/LearningOS",
      piVersion: "1.5.2",
      nodeVersion: "v22.13.0",
      links: [
        { label: "Plano V3.6", href: "https://example.com/docs/plans/learning-os-v3.6.md" },
        { label: "Guia de voz", href: "https://example.com/docs/design/v3.7/voz.md" },
      ],
    },
    modelsJson: {
      path: "/home/gabriel/.pi/agent/models.json",
      providers: ["opencode-go", "openai"],
      issues: [
        {
          kind: "missing_provider",
          text: "o provedor openai está no models.json mas o Pi não o listou: confira a chave (OPENAI_API_KEY) em Chaves de API",
          line: null,
          column: null,
          provider: "openai",
          env: "OPENAI_API_KEY",
        },
      ],
    },
    ...overrides,
  };
}

describe("S-228 — Configurações V3.7", () => {
  it("the area follows the V3.7 tokens: serif page title, hairline lists, at most one primary button per block", async () => {
    const config = await loadConfig();
    const css = readFileSync(CONFIG_CSS, "utf8");
    const appCss = readFileSync(APP_CSS, "utf8");
    assert.match(appCss, /header h1\s*\{[^}]*font-family:\s*var\(--font-serif\)/s, "the page title is serif");
    assert.match(
      css,
      /\.config-layout\s*\{[^}]*grid-template-columns:\s*180px/s,
      "sections sit beside a sub-navigation",
    );
    assert.match(css, /\.config-nav\s*\{[^}]*position:\s*sticky/s, "the section menu is sticky on the left");
    assert.match(css, /@media\s*\(max-width:\s*1100px\)/, "narrow screens put the sections under the title");
    assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b|rgba?\(/, "the area CSS takes colours from the V3.7 tokens");
    assert.doesNotMatch(css, /font-family\s*:/, "the area CSS takes type from the tokens and components");

    const body = fakeNode("div");
    config.renderConfigArea(configFixture(), body, fakeDocument());
    assert.doesNotThrow(() => assertDesignRules(body, { area: "config" }));
    const lists = allNodes(body).filter((node) => /(?:backup-list|profile-list)/.test(node.className));
    assert.ok(lists.length >= 2, "backup and profile lists use the hairline list component");
    for (const list of lists) assert.match(list.className, /\brule-list\b/);
    for (const section of byClass(body, "config-section")) {
      const primary = allNodes(section).filter((node) => node.className.split(/\s+/).includes("btn--primary"));
      assert.ok(primary.length <= 1, `${textOf(section).slice(0, 40)} has at most one primary action`);
    }
  });

  it("a models.json model with cost is shown with its price", async () => {
    const fromModelsJson = mergeCatalog([], [], {
      providers: {
        moonshot: {
          name: "Moonshot AI",
          models: [
            {
              id: "kimi-k3",
              name: "Kimi K3",
              input: ["text", "image"],
              cost: { input: 3, output: 15 },
            },
          ],
        },
      },
    });
    const model = fromModelsJson.models.find((entry) => entry.provider === "moonshot" && entry.id === "kimi-k3");
    assert.ok(model, "the models.json model is in the catalog");
    assert.deepEqual(model.cost, { input: 3, output: 15 }, "cost survives mergeCatalog");

    const fromPiCatalog = mergeCatalog(
      [
        {
          provider: "moonshot",
          id: "kimi-k3",
          name: "Kimi K3",
          input: ["text"],
          cost: { input: 4, output: 16 },
        },
      ],
      [],
      null,
    );
    assert.deepEqual(
      fromPiCatalog.models.find((entry) => entry.id === "kimi-k3")?.cost,
      { input: 4, output: 16 },
      "the Pi catalog cost survives too",
    );

    const config = await loadConfig();
    const body = fakeNode("div");
    config.renderConfigArea(
      configFixture({ models: fromModelsJson.models, providers: fromModelsJson.providers, modelsJson: undefined }),
      body,
      fakeDocument(),
    );
    const price = byClass(body, "model-price")[0];
    assert.ok(price, "the price line is rendered");
    assert.equal(price?.textContent, "US$ 3 / US$ 15 por 1M");
    assert.doesNotMatch(textOf(body), /sem preço/);
  });

  it("the sub-navigation jumps to each section and #/config/rotina opens Rotina", async () => {
    const config = await loadConfig();
    const body = fakeNode("div");
    const documentRef = fakeDocument("#/config/rotina");
    config.renderConfigArea(configFixture(), body, documentRef);

    const links = allNodes(body).filter(
      (node) => node.tag === "a" && node.className.split(/\s+/).includes("config-nav__link"),
    );
    assert.deepEqual(
      links.map((link) => link.textContent),
      [
        "Modelo e chaves",
        "Rotina",
        "Lembretes",
        "Backup",
        "Dois computadores",
        "Orçamento",
        "Perfis",
        "Recursos",
        "Sobre",
      ],
    );
    for (const link of links) assert.match(link.href, /^#\/config\/[a-z-]+$/);
    const routineLink = links.find((link) => link.textContent === "Rotina");
    assert.ok(routineLink);
    assert.equal(routineLink.getAttribute("aria-current"), "true", "#/config/rotina marks Rotina");

    const active = byClass(body, "config-section--active");
    assert.equal(active.length, 1, "exactly one section is active");
    assert.match(textOf(active[0]!), /^Rotina\b/);

    const modeloLink = links.find((link) => link.textContent === "Modelo e chaves");
    assert.ok(modeloLink);
    modeloLink.dispatch("click", { preventDefault: () => undefined });
    assert.equal(documentRef.defaultView?.location.hash, "#/config/modelo");
    assert.equal(modeloLink.getAttribute("aria-current"), "true");
    assert.match(textOf(byClass(body, "config-section--active")[0]!), /Modelo e chaves/);
  });

  it("providers without a key are a quiet line, not a red card", async () => {
    const config = await loadConfig();
    const body = fakeNode("div");
    const documentRef = fakeDocument("#/config/modelo");
    config.renderConfigArea(configFixture(), body, documentRef);

    assert.equal(byClass(body, "models-json-card").length, 0, "no red card for a provider without a key");
    assert.doesNotMatch(textOf(body), /o provedor openai está no models\.json mas o Pi não o listou/);
    const line = byClass(body, "missing-key-line")[0];
    assert.ok(line, "the quiet provider line is rendered");
    assert.match(textOf(line!), /provedores no models\.json sem chave:/);
    assert.match(textOf(line!), /opencode-go/);
    assert.match(textOf(line!), /openai/);
    const add = allNodes(line!).filter((node) => node.tag === "button" && node.textContent === "adicionar chave");
    assert.equal(add.length, 2, "each provider without a key offers adicionar chave");

    add[0]?.dispatch("click");
    assert.ok(
      allNodes(body).some(
        (node) => node.className.split(/\s+/).includes("key-row") && textOf(node).includes("OpenCode Go"),
      ),
      "adicionar chave reveals the provider key row",
    );

    const invalidBody = fakeNode("div");
    config.renderConfigArea(
      configFixture({
        modelsJson: {
          path: "/home/gabriel/.pi/agent/models.json",
          providers: [],
          issues: [
            {
              kind: "invalid_json",
              text: "o arquivo models.json tem um erro na linha 4, coluna 5: Expected ',' or '}'",
              line: 4,
              column: 5,
              provider: null,
              env: null,
            },
          ],
        },
      }),
      invalidBody,
      fakeDocument(),
    );
    assert.equal(byClass(invalidBody, "models-json-card").length, 1, "an invalid models.json keeps the red card");
  });

  it("Sobre shows version, commit, data folder, Pi and Node", async () => {
    const config = await loadConfig();
    const copied: string[] = [];
    const body = fakeNode("div");
    const documentRef = fakeDocument("#/config/sobre");
    documentRef.defaultView!.navigator = {
      clipboard: {
        writeText: async (value: string) => {
          copied.push(value);
        },
      },
    };
    config.renderConfigArea(configFixture(), body, documentRef);

    const sobre = byClass(body, "config-section").find((section) => textOf(section).startsWith("Sobre"));
    assert.ok(sobre, "the Sobre section exists");
    const text = textOf(sobre!);
    assert.match(text, /3\.6\.0-dev/);
    assert.match(text, /abc1234def5678/);
    assert.match(text, /\/home\/gabriel\/LearningOS/);
    assert.match(text, /1\.5\.2/);
    assert.match(text, /v22\.13\.0/);
    const links = allNodes(sobre!).filter((node) => node.tag === "a");
    assert.ok(
      links.some((link) => link.href.includes("/docs/plans/")),
      "link to the plan in docs/",
    );
    assert.ok(
      links.some((link) => link.href.includes("/docs/design/")),
      "link to the guide in docs/",
    );

    const copy = buttonByText(sobre!, "copiar caminho");
    copy.dispatch("click");
    await Promise.resolve();
    assert.deepEqual(copied, ["/home/gabriel/LearningOS"], "copiar caminho copies the data folder");

    const view = configSobreView(
      { dir: "/tmp/dados/perfis/gabriel" },
      { ...process.env, LEARNING_OS_PI_VERSION: "1.5.2" },
    );
    assert.match(view.version, /^\d+\.\d+\.\d+/);
    assert.equal(typeof view.commit === "string" || view.commit === null, true);
    assert.equal(view.dataFolder, "/tmp/dados");
    assert.equal(view.piVersion, "1.5.2");
    assert.equal(view.nodeVersion, process.version);
    assert.ok(view.links.some((link) => link.href.includes("docs/plans/")));
    assert.ok(view.links.some((link) => link.href.includes("docs/design/")));
  });

  it("an empty routine day is one row with the switch off", async () => {
    const config = await loadConfig();
    const body = fakeNode("div");
    config.renderRoutineSection(
      {
        area: "config.rotina",
        timeZone: "UTC",
        weeklyMinutes: 60,
        days: [
          {
            weekday: 1,
            key: "seg",
            label: "segunda",
            minutes: 60,
            slots: [{ start: "19:00", end: "20:00" }],
            start: "19:00",
            end: "20:00",
            text: "19:00–20:00",
          },
          { weekday: 2, key: "ter", label: "terça", minutes: 0, slots: [], start: null, end: null, text: "—" },
        ],
        exceptions: [],
        actions: [],
      },
      body,
      fakeDocument(),
      { onCommand: () => {} },
    );

    const grid = byClass(body, "routine-grid")[0];
    assert.ok(grid);
    assert.equal(byClass(grid, "routine-day").length, 7, "the grid still paints seven days");
    const empty = byClass(grid, "routine-day").find((row) => /terça/.test(textOf(row)));
    assert.ok(empty, "Tuesday is rendered");
    assert.match(empty.className, /\broutine-day--off\b/);
    assert.match(textOf(empty), /terça.*estudo neste dia/);
    assert.equal(
      allNodes(empty).filter((node) => node.tag === "input" && node.type === "time").length,
      0,
      "an off day starts with no time inputs",
    );
    const toggle = allNodes(empty).find((node) => node.getAttribute("role") === "switch");
    assert.ok(toggle, "the day has its switch");
    toggle.checked = true;
    toggle.dispatch("change");
    assert.equal(
      allNodes(empty).filter((node) => node.tag === "input" && node.type === "time").length,
      2,
      "turning the day on reveals the start and end time fields",
    );
  });

  it("Configurações passes the design rules", async () => {
    const config = await loadConfig();
    const body = fakeNode("div");
    config.renderConfigArea(configFixture(), body, fakeDocument("#/config/modelo"));
    assert.doesNotThrow(() => assertDesignRules(body, { area: "config" }));
  });
});
