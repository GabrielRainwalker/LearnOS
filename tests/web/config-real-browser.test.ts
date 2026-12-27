/**
 * S-269 — Configurações seen in a real DOM: a short provider list, one-step
 * model choice, no lone dashes in the section menu, a backup section without a
 * redundant list button and a plain weekly routine total.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";

interface DomNode {
  nodeType: number;
  tagName?: string;
  className?: string;
  textContent: string | null;
  hidden?: boolean;
  open?: boolean;
  value?: string;
  type?: string;
  id?: string;
  attrs?: Record<string, string>;
  children?: Iterable<DomNode>;
  childNodes?: Iterable<DomNode>;
  parentNode?: DomNode | null;
  getAttribute?(name: string): string | null;
  setAttribute?(name: string, value: string): void;
  removeAttribute?(name: string): void;
  addEventListener?(type: string, listener: (event?: unknown) => void): void;
  dispatchEvent?(event: unknown): boolean;
  querySelector?(selector: string): DomNode | null;
  querySelectorAll?(selector: string): Iterable<DomNode> & { readonly length: number };
}

interface Page {
  window: {
    Event: new (type: string, options?: { bubbles?: boolean }) => object;
  };
  document: DomNode & {
    createElement(tag: string): DomNode;
    body: DomNode;
  };
}

interface ConfigModule {
  renderConfigArea(config: unknown, body: DomNode, documentRef: unknown, handlers?: unknown): unknown;
  renderRoutineSection(view: unknown, body: DomNode, documentRef: unknown, handlers?: unknown): unknown;
  renderBackupsSection(view: unknown, body: DomNode, documentRef: unknown, handlers?: unknown): unknown;
}

const CONFIG_URL = new URL("../../web/public/areas/config.js", import.meta.url).href;
const CONFIG_CSS = new URL("../../web/public/areas/config.css", import.meta.url);

let cached: Promise<ConfigModule> | null = null;
function loadConfig(): Promise<ConfigModule> {
  if (cached === null) cached = import(CONFIG_URL) as Promise<ConfigModule>;
  return cached;
}

function createPage(): Page {
  return parseHTML("<!doctype html><html><body></body></html>") as unknown as Page;
}

function provider(id: string, label: string, keyConfigured = true) {
  return {
    id,
    label,
    labels: [label],
    keyConfigured,
    keyHint: keyConfigured ? "…1234" : null,
    env: `${id.toUpperCase().replaceAll("-", "_")}_API_KEY`,
  };
}

function baseFixture(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    providers: [
      provider("moonshot", "Moonshot AI", true),
      provider("openai", "OpenAI", false),
      provider("opencode-go", "OpenCode Go", false),
      provider("anthropic", "Anthropic", false),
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
      {
        provider: "openai",
        id: "gpt-5",
        label: "GPT 5",
        reasoning: true,
        input: ["text"],
        cost: { input: 4, output: 16 },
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
    current: { provider: "openai", id: "gpt-5" },
    default: { provider: "openai", id: "gpt-5" },
    features: [],
    routine: { timeZone: "UTC", weeklyMinutes: 0, days: [], exceptions: [], actions: [] },
    reminders: { path: "learning-os.ics", settings: { icsAuto: false }, status: "", actions: [] },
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
    profiles: { active: "gabriel", profiles: [{ name: "gabriel", active: true }], actions: [] },
    theme: "light",
    sobre: {
      version: "3.8.0",
      commit: "abc1234",
      dataFolder: "/tmp/dados",
      piVersion: "1.5.2",
      nodeVersion: "v22.13.0",
      links: [],
    },
    ...overrides,
  };
}

function allNodes(root: DomNode): DomNode[] {
  const nodes: DomNode[] = [root];
  const children = root.querySelectorAll?.("*") ?? [];
  for (const node of children) nodes.push(node);
  return nodes;
}

function byClass(root: DomNode, className: string): DomNode[] {
  return allNodes(root).filter((node) =>
    String(node.className ?? "")
      .split(/\s+/u)
      .includes(className),
  );
}

function buttons(root: DomNode): DomNode[] {
  return allNodes(root).filter((node) => String(node.tagName ?? "").toLowerCase() === "button");
}

function buttonByText(root: DomNode, label: string): DomNode {
  const found = buttons(root).find((node) => String(node.textContent ?? "").trim() === label);
  assert.ok(found !== undefined, `missing button '${label}'`);
  return found;
}

function hasButtonText(root: DomNode, label: string): boolean {
  return buttons(root).some((node) => String(node.textContent ?? "").trim() === label);
}

function visibleText(root: DomNode): string {
  const parts: string[] = [];
  const visit = (node: DomNode): void => {
    if (node.nodeType === 3) {
      const text = String(node.textContent ?? "");
      if (text.trim().length > 0) parts.push(text);
      return;
    }
    if (node.nodeType !== 1) return;
    if (node.hidden === true || node.getAttribute?.("hidden") !== null) return;
    const tag = String(node.tagName ?? "").toLowerCase();
    if (tag === "details" && node.open !== true) {
      const summary = Array.from(node.children ?? []).find(
        (child) => String(child.tagName ?? "").toLowerCase() === "summary",
      );
      if (summary !== undefined) visit(summary);
      return;
    }
    for (const child of node.childNodes ?? []) visit(child);
  };
  visit(root);
  return parts.join(" ");
}

function click(node: DomNode, windowRef: Page["window"]): void {
  node.dispatchEvent?.(new windowRef.Event("click", { bubbles: true }));
}

async function settle(): Promise<void> {
  for (let step = 0; step < 6; step += 1) await new Promise<void>((resolve) => setImmediate(resolve));
}

describe("S-269 — Configurações in a real DOM", () => {
  it("Chaves de API lists only providers with a key and the selected model's provider", async () => {
    const config = await loadConfig();
    const page = createPage();
    const body = page.document.createElement("div");
    // The selected model's provider (OpenAI) has no key; it is the one extra row.
    config.renderConfigArea(baseFixture(), body, page.document);

    const rows = byClass(body, "config-key-row");
    assert.equal(rows.length, 2, "only the keyed provider and the selected model's provider are rows");
    assert.ok(rows.some((row) => String(row.textContent).includes("Moonshot AI")));
    const selected = rows.find((row) => String(row.textContent).includes("OpenAI"));
    assert.ok(selected, "the selected model's keyless provider is listed");
    assert.match(String(selected.textContent), /sem chave/u);
    assert.equal(
      rows.some((row) => /OpenCode Go|Anthropic/u.test(String(row.textContent))),
      false,
      "the other keyless providers are not rendered as rows",
    );
    assert.equal(hasButtonText(body, "Adicionar chave de outro provedor"), true);

    const css = readFileSync(CONFIG_CSS, "utf8");
    assert.match(css, /\.config-keys-rows\s*\{[^}]*gap:\s*var\(--space-3\)/s, "rows are spaced by --space-3");
    assert.match(css, /\.config-keys-rows > \.key-row-wrap > \.config-key-row\s*\{[^}]*padding:\s*0/s);
  });

  it("Adicionar chave de outro provedor opens a listbox of the other providers and then the inline key row", async () => {
    const config = await loadConfig();
    const page = createPage();
    const body = page.document.createElement("div");
    config.renderConfigArea(baseFixture(), body, page.document);

    click(buttonByText(body, "Adicionar chave de outro provedor"), page.window);
    const picker = byClass(body, "key-add-picker")[0];
    assert.ok(picker, "the inline picker host exists");
    assert.notEqual(picker.hidden, true, "the picker is shown");
    const listbox = byClass(picker, "listbox")[0];
    assert.ok(listbox, "the other providers use a listbox");
    let options = byClass(picker, "listbox__option-label").map((node) => String(node.textContent ?? "").trim());
    assert.deepEqual(options, ["Anthropic", "OpenCode Go"], "other providers are sorted by name");

    for (const letter of ["o", "p", "e", "n"]) {
      const event = new page.window.Event("keydown", { bubbles: true }) as {
        key?: string;
        preventDefault?: () => void;
      };
      event.key = letter;
      event.preventDefault = () => undefined;
      picker.dispatchEvent?.(event);
    }
    options = byClass(picker, "listbox__option-label").map((node) => String(node.textContent ?? "").trim());
    assert.deepEqual(options, ["OpenCode Go"], "typing filters the listbox providers");

    const option = byClass(picker, "listbox__option")[0];
    assert.ok(option, "the filtered provider option is clickable");
    click(option, page.window);

    assert.equal(picker.hidden, true, "choosing closes the picker");
    const row = byClass(body, "config-key-row").find((candidate) =>
      String(candidate.textContent ?? "").includes("OpenCode Go"),
    );
    assert.ok(row, "choosing reveals the provider's key row");
    const editor = byClass(row, "key-editor-row")[0];
    assert.ok(editor);
    assert.notEqual(editor.hidden, true, "the Nova chave row opens inline");
    const input = allNodes(editor).find((node) => String(node.tagName ?? "").toLowerCase() === "input");
    assert.equal(input?.type, "password");
    assert.ok(hasButtonText(editor, "Salvar"));
    assert.ok(hasButtonText(editor, "Cancelar"));
    assert.match(String(editor.textContent), /Nova chave/u);
  });

  it("choosing a model applies it at once and there is no Aplicar button", async () => {
    const config = await loadConfig();
    const page = createPage();
    const body = page.document.createElement("div");
    const applied: unknown[] = [];
    config.renderConfigArea(
      baseFixture({
        providers: [provider("moonshot", "Moonshot AI", true), provider("openrouter", "OpenRouter", true)],
        models: [
          {
            provider: "moonshot",
            id: "kimi-k3",
            label: "Kimi K3",
            reasoning: true,
            input: ["text", "image"],
            cost: { input: 3, output: 15 },
          },
          {
            provider: "openrouter",
            id: "llama-3",
            label: "Llama 3",
            reasoning: true,
            input: ["text"],
            cost: { input: 1, output: 2 },
          },
        ],
        current: { provider: "moonshot", id: "kimi-k3" },
        default: { provider: "moonshot", id: "kimi-k3" },
      }),
      body,
      page.document,
      {
        model: {
          apply: (choice: unknown) => {
            applied.push(choice);
          },
        },
      },
    );

    assert.equal(hasButtonText(body, "Aplicar"), false, "the separate Aplicar button is gone");
    const modelBody = byClass(body, "config-model")[0];
    assert.ok(modelBody);
    const trigger = byClass(modelBody, "listbox__button")[0];
    assert.ok(trigger);
    click(trigger, page.window);
    const llama = byClass(modelBody, "listbox__option").find((option) =>
      String(option.textContent ?? "").includes("Llama 3"),
    );
    assert.ok(llama, "the model option is rendered");
    click(llama, page.window);
    await settle();

    assert.deepEqual(applied, [{ provider: "openrouter", modelId: "llama-3", makeDefault: true }]);
    assert.equal(String(trigger.textContent ?? "").trim(), "Llama 3");
    const note = byClass(modelBody, "model-note")[0];
    assert.equal(String(note?.textContent ?? "").trim(), "Modelo alterado para Llama 3");
  });

  it("the model button shows only the model label; details are in a muted line", async () => {
    const config = await loadConfig();
    const page = createPage();
    const body = page.document.createElement("div");
    config.renderConfigArea(
      baseFixture({
        providers: [provider("moonshot", "Moonshot AI", true), provider("openai", "OpenAI", true)],
        models: [
          {
            provider: "moonshot",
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
            cost: { input: 4, output: 16 },
          },
        ],
        current: { provider: "moonshot", id: "kimi-k3" },
        default: { provider: "moonshot", id: "kimi-k3" },
      }),
      body,
      page.document,
    );

    const modelBody = byClass(body, "config-model")[0];
    assert.ok(modelBody);
    const trigger = byClass(modelBody, "listbox__button")[0];
    assert.ok(trigger);
    assert.equal(String(trigger.textContent ?? "").trim(), "Kimi K3", "the closed button is only the label");
    assert.doesNotMatch(String(trigger.textContent), /Moonshot|US\$|lê imagens/u);

    const detail = byClass(modelBody, "model-detail")[0];
    assert.ok(detail, "there is a muted detail line under the button");
    assert.match(String(detail.textContent), /Moonshot AI/u);
    assert.match(String(detail.textContent), /lê imagens/u);
    assert.match(String(detail.textContent), /US\$ 3,00 entrada · US\$ 15,00 saída por milhão de tokens/u);
    assert.match(String(detail.className), /\barea-note\b/u, "the detail line is muted");

    click(trigger, page.window);
    const option = byClass(modelBody, "listbox__option").find((node) =>
      String(node.textContent ?? "").includes("Kimi K3"),
    );
    assert.ok(option);
    const optionDetail = byClass(option, "listbox__option-detail")[0];
    assert.equal(
      String(optionDetail?.textContent ?? "").trim(),
      "lê imagens · US$ 3,00 entrada · US$ 15,00 saída por milhão de tokens",
    );
    const css = readFileSync(CONFIG_CSS, "utf8");
    assert.match(css, /\.model-detail\s*\{[^}]*color:\s*var\(--text-muted\)/s);
  });

  it("the section menu never shows a lone dash", async () => {
    const config = await loadConfig();
    const page = createPage();
    const body = page.document.createElement("div");
    config.renderConfigArea(
      baseFixture({
        profiles: { active: "default", profiles: [{ name: "default", active: true }], actions: [] },
        sobre: { links: [] },
        theme: undefined,
      }),
      body,
      page.document,
    );

    const menuValues = () => byClass(body, "config-nav__value").map((node) => String(node.textContent ?? "").trim());
    assert.equal(
      menuValues().some((value) => value === "—"),
      false,
      "no menu section shows a lone dash",
    );
    const items = byClass(body, "config-nav__item");
    const menuValueFor = (label: string): string | null => {
      const item = items.find((candidate) =>
        byClass(candidate, "config-nav__link").some((link) => String(link.textContent ?? "").trim() === label),
      );
      assert.ok(item, `missing menu item ${label}`);
      const value = byClass(item, "config-nav__value")[0];
      return value === undefined ? null : String(value.textContent ?? "").trim();
    };
    assert.equal(menuValueFor("Perfis"), "Perfil padrão", "the default profile reads Perfil padrão");
    assert.equal(menuValueFor("Sobre"), null, "Sobre shows nothing when there is no value");
    assert.equal(menuValueFor("Recursos"), "igual ao sistema", "Recursos keeps its value");

    const secondPage = createPage();
    const secondBody = secondPage.document.createElement("div");
    config.renderConfigArea(
      baseFixture({
        profiles: { profiles: [], actions: [] },
        sobre: { links: [] },
        theme: "light",
      }),
      secondBody,
      secondPage.document,
    );
    const secondItems = byClass(secondBody, "config-nav__item");
    for (const label of ["Perfis", "Sobre"]) {
      const item = secondItems.find((candidate) =>
        byClass(candidate, "config-nav__link").some((link) => String(link.textContent ?? "").trim() === label),
      );
      assert.ok(item, `missing menu item ${label}`);
      const value = byClass(item, "config-nav__value")[0];
      assert.equal(value, undefined, `${label} renders no value when there is none`);
    }
    assert.equal(
      byClass(secondBody, "config-nav__value").some((node) => String(node.textContent ?? "").trim() === "—"),
      false,
    );
  });

  it("Backup has no Listar backups button and shows the data folder only inside Detalhes técnicos", async () => {
    const config = await loadConfig();
    const page = createPage();
    const body = page.document.createElement("div");
    const record = {
      backupId: "learner-20261226T231000Z-pre-migration",
      kind: "learner",
      file: "/dados/privados/backups/learner-20261226T231000Z-pre-migration.sqlite",
      sha256: "0".repeat(64),
      bytes: 290816,
      createdAt: "2026-12-26T23:10:00.000Z",
      reason: "pre-migration",
    };
    config.renderBackupsSection(
      {
        area: "config.backups",
        folder: "/dados/privados",
        last: record,
        records: [record],
        now: "2026-12-26T15:00:00.000Z",
        timeZone: "America/Sao_Paulo",
        actions: [{ label: "Listar backups", command: "/backup list" }],
      },
      body,
      page.document,
      { onCommand: () => undefined },
    );

    assert.equal(hasButtonText(body, "Listar backups"), false, "the redundant list button is gone");
    assert.ok(hasButtonText(body, "Fazer backup agora"));
    assert.ok(hasButtonText(body, "Trocar pasta"));
    assert.ok(buttonByText(body, "Fazer backup agora").className?.split(/\s+/u).includes("btn--primary"));
    assert.ok(buttonByText(body, "Trocar pasta").className?.split(/\s+/u).includes("btn--secondary"));

    const visible = visibleText(body);
    assert.match(visible, /Os backups ficam na pasta de dados deste computador\./u);
    assert.doesNotMatch(visible, /\/dados\/privados/u, "the data folder path is not visible");

    const details = allNodes(body).find(
      (node) =>
        String(node.tagName ?? "").toLowerCase() === "details" &&
        byClass(node, "config-technical__summary").some(
          (summary) => String(summary.textContent ?? "").trim() === "Detalhes técnicos",
        ),
    );
    assert.ok(details, "the backup section has a Detalhes técnicos disclosure");
    assert.notEqual(details.open, true, "the disclosure starts closed");
    assert.match(String(details.textContent), /\/dados\/privados/u, "the data folder lives inside the disclosure");
  });

  it("a routine with no times says Nenhum horário definido", async () => {
    const config = await loadConfig();
    const page = createPage();
    const body = page.document.createElement("div");
    config.renderRoutineSection(
      {
        area: "config.rotina",
        timeZone: "UTC",
        weeklyMinutes: 0,
        days: [],
        exceptions: [],
        actions: [],
      },
      body,
      page.document,
      { onCommand: () => undefined },
    );

    const weekly = byClass(body, "routine-weekly-total")[0];
    assert.ok(weekly);
    assert.equal(String(weekly.textContent ?? "").trim(), "Nenhum horário definido");
    assert.doesNotMatch(visibleText(body), /0 min por semana/u);
  });
});
