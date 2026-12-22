/**
 * S-222 — the V3.7 shell: grouped menu, one-line page header, hidden empty
 * version banner, useful-or-hidden side column, training pointer, fresh
 * notices, 409/423 as states and the shell passing the design rules.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import {
  createDom,
  type DomShim,
  installDom,
  type ShimDocument,
  type ShimElement,
  ShimEventSource,
  type ShimFetch,
  type ShimResponse,
} from "./dom-shim.ts";
import { assertDesignRules } from "./helpers/design-rules.ts";

interface AppModule {
  MENU: { id: string; label: string; href: string }[];
  contextForArea(area: string, state?: Record<string, unknown>): { title: string; lines: string[] };
  renderContextColumn(
    container: ShimElement,
    area: string,
    state: Record<string, unknown>,
    doc?: ShimDocument,
  ): ShimElement;
}

interface HeaderModule {
  tutorLineText(catalog: unknown, state?: unknown): string;
  invalidModelsJsonText(view: unknown): string | null;
}

interface ContextModule {
  plainContextForArea(
    area: string,
    state?: Record<string, unknown>,
  ): {
    title: string;
    lines: string[];
    actions?: { label: string; command: string }[];
  };
  renderContextColumn(
    container: ShimElement,
    area: string,
    state: Record<string, unknown>,
    doc?: ShimDocument,
  ): ShimElement;
  contextColumnUseful(area: string, state?: Record<string, unknown>): boolean;
  readContextColumnChoice(storage: unknown, area: string): boolean | null;
  writeContextColumnChoice(storage: unknown, area: string, visible: boolean): boolean;
}

interface StreamModule {
  noticeSeenKey(message: string): string;
}

const APP_URL = new URL("../../web/public/app.js", import.meta.url).href;
const HEADER_URL = new URL("../../web/public/shell/header.js", import.meta.url).href;
const CONTEXT_URL = new URL("../../web/public/shell/context.js", import.meta.url).href;
const STREAM_URL = new URL("../../web/public/shell/stream.js", import.meta.url).href;
const CSS_URL = new URL("../../web/public/app.css", import.meta.url);
const INDEX_URL = new URL("../../web/public/index.html", import.meta.url);

const PAGE_HREF = "http://127.0.0.1:9/?t=shell-v36";
let bootCount = 0;

const CATALOG = {
  current: { provider: "moonshot", id: "kimi-k3" },
  default: { provider: "moonshot", id: "kimi-k3" },
  providers: [
    { id: "moonshot", label: "Moonshot AI", keyConfigured: true, keyHint: "…1234", env: "MOONSHOT_API_KEY" },
    { id: "openai", label: "OpenAI", keyConfigured: false, keyHint: null, env: "OPENAI_API_KEY" },
  ],
  models: [
    {
      provider: "moonshot",
      id: "kimi-k3",
      label: "Kimi K3",
      reasoning: true,
      input: ["text"],
      cost: { input: 3, output: 15 },
    },
  ],
  routine: {},
  backups: {},
  sync: {},
  budget: {},
  profiles: {},
  featured: [],
};

function reply(status: number, payload: unknown): ShimResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  };
}

function element(doc: ShimDocument, tag: string, id?: string): ShimElement {
  const node = doc.createElement(tag);
  if (id !== undefined) node.id = id;
  return node;
}

interface PageOptions {
  hash?: string;
  catalog?: unknown;
  version?: unknown;
  reviewDue?: number;
  statuses?: Record<string, number>;
  storage?: Record<string, string>;
  diagnostic?: boolean;
}

interface BootedPage {
  dom: DomShim;
  app: AppModule;
  menu: ShimElement;
  header: ShimElement;
  conversation: ShimElement;
  contextColumn: ShimElement;
  areaBody: ShimElement;
  connection: ShimElement;
  localStorage: DomShim["window"]["localStorage"];
}

function buildShell(doc: ShimDocument): {
  menu: ShimElement;
  header: ShimElement;
  conversation: ShimElement;
  contextColumn: ShimElement;
  areaBody: ShimElement;
  connection: ShimElement;
} {
  const menu = element(doc, "nav", "menu");
  const header = element(doc, "header");
  const main = element(doc, "main", "main-column");
  const conversation = element(doc, "section", "conversation");
  const areaView = element(doc, "section", "area-view");
  areaView.hidden = true;
  const areaHeading = element(doc, "h2", "area-title");
  const areaBody = element(doc, "div", "area-body");
  const areaActions = element(doc, "div", "area-actions");
  areaView.append(areaHeading, areaBody, areaActions);

  const footer = element(doc, "footer");
  const form = element(doc, "form", "input-form");
  const field = element(doc, "textarea", "text");
  const submit = doc.createElement("button");
  submit.type = "submit";
  submit.textContent = "Enviar";
  form.append(field, submit);
  footer.append(form);

  const contextColumn = element(doc, "aside", "context-column");
  const widgetSection = element(doc, "section", "widget");
  const widget = element(doc, "div", "widget");
  widgetSection.append(widget);
  const toasts = element(doc, "div", "toasts");
  contextColumn.append(widgetSection, toasts);

  const connection = element(doc, "span", "connection");
  connection.textContent = "conectando…";
  menu.append(connection);

  main.append(header, conversation, areaView, footer);
  doc.body.append(menu, main, contextColumn);
  return { menu, header, conversation, contextColumn, areaBody, connection };
}

async function settle(): Promise<void> {
  for (let step = 0; step < 40; step += 1) await new Promise<void>((resolve) => setImmediate(resolve));
}

async function bootPage(options: PageOptions = {}): Promise<BootedPage> {
  const href = PAGE_HREF;
  const hash = options.hash ?? "#/estudar";
  const dom = createDom({ href, hash });
  for (const [key, value] of Object.entries(options.storage ?? {})) {
    dom.window.localStorage.setItem(key, value);
  }
  const shellRefs = buildShell(dom.document);
  const statuses = options.statuses ?? {};
  const reviewDue = options.reviewDue ?? 0;
  const fetchStub: ShimFetch = async (input) => {
    const url = new URL(typeof input === "string" ? input : input.href, href);
    const forced = statuses[url.pathname];
    if (forced !== undefined) return reply(forced, { error: "estado" });
    const path = url.pathname;
    if (path === "/api/config/models") return reply(200, options.catalog ?? CATALOG);
    if (path === "/api/config/features") return reply(200, { features: [] });
    if (path === "/api/widget") return reply(200, { widget: [], status: null });
    if (path === "/api/version") return reply(200, options.version ?? { stale: false, launcher: false });
    if (path === "/api/ui-pending") return reply(200, { dialogs: [] });
    if (path === "/api/commands") return reply(200, { commands: [{ name: "study", description: "estudar" }] });
    if (path === "/api/view/reviews") {
      return reply(200, {
        area: "reviews",
        disciplines: [],
        due: Array.from({ length: reviewDue }, (_, index) => ({
          targetId: `alvo-${index + 1}`,
          question: "Revisão",
          dueAt: "2026-12-14T20:00:00.000Z",
          discipline: null,
          concurso: null,
        })),
        routine: null,
      });
    }
    if (path === "/api/view/inicio") {
      return reply(200, {
        greeting: "Olá, Gabriel",
        dateLabel: "segunda, 14 de dezembro",
        routine: { label: "Rotina padrão" },
        plannedMinutes: 25,
        plan: [],
        onboarding: { dismissed: true, steps: [] },
        actions: [],
        week: [],
      });
    }
    if (path === "/api/view/aprofundar") {
      return reply(200, {
        selected: null,
        subjects: [],
        sources: [],
        candidates: [],
        synthesis: null,
        actions: [],
      });
    }
    if (path === "/api/view/caderno") return reply(200, { notes: [], targets: [], query: "", targetId: "" });
    if (path === "/api/view/exam.current") {
      if (options.diagnostic === true) {
        return reply(200, {
          mode: "diagnostic",
          examId: "treino-1",
          index: 0,
          step: "",
          question: "Pergunta",
          options: [],
          answered: 0,
          total: 1,
        });
      }
      return reply(404, {});
    }
    if (path === "/api/view/study.current") return reply(404, {});
    if (path === "/api/scan") return reply(404, {});
    return reply(404, {});
  };
  dom.window.fetch = fetchStub;
  installDom(dom);
  bootCount += 1;
  const appUrl = new URL(APP_URL);
  appUrl.searchParams.set("case", String(bootCount));
  const app = (await import(appUrl.href)) as AppModule;
  await settle();
  return {
    dom,
    app,
    menu: shellRefs.menu,
    header: shellRefs.header,
    conversation: shellRefs.conversation,
    contextColumn: shellRefs.contextColumn,
    areaBody: shellRefs.areaBody,
    connection: shellRefs.connection,
    localStorage: dom.window.localStorage,
  };
}

function allNodes(root: ShimElement | null): ShimElement[] {
  if (root === null) return [];
  return [root, ...root.children.flatMap((child) => allNodes(child))];
}

function byClass(root: ShimElement | null, className: string): ShimElement[] {
  return allNodes(root).filter((node) => node.className.split(/\s+/).includes(className));
}

function byText(root: ShimElement | null, text: string): ShimElement | undefined {
  return allNodes(root).find((node) => node.textContent === text);
}

function textOf(root: ShimElement | null): string {
  if (root === null) return "";
  return [root.textContent, ...root.children.map((child) => textOf(child))].filter((part) => part.length > 0).join(" ");
}

function navigate(dom: DomShim, hash: string): void {
  dom.window.location.hash = hash;
  dom.window.dispatchEvent({ type: "hashchange" });
}

function pageStream(): ShimEventSource | undefined {
  return ShimEventSource.instances.find((stream) => stream.url.includes("/api/events"));
}

describe("S-222 — the V3.7 shell", () => {
  it("the menu has the wordmark, the three labelled groups, Configurações last and the tutor line with its state", async () => {
    const page = await bootPage({ reviewDue: 2 });
    const html = readFileSync(INDEX_URL, "utf8");
    const css = readFileSync(CSS_URL, "utf8");
    for (const text of ["Learning", "Estudo", "Materiais", "Metas", "Tutor:"]) {
      assert.ok(html.includes(text), `index.html names ${text}`);
    }
    assert.deepEqual(
      byClass(page.menu, "menu-group-label").map((node) => node.textContent),
      ["Estudo", "Materiais", "Metas"],
    );
    assert.match(textOf(page.menu), /Learning?_?OS|Learning _ OS|Learning_OS/);
    const links = allNodes(page.menu).filter((node) => node.tag.toLowerCase() === "a");
    assert.deepEqual(
      links.map((link) => link.getAttribute("data-menu-id")),
      [
        "inicio",
        "estudar",
        "revisoes",
        "aprofundar",
        "biblioteca",
        "caderno",
        "concursos",
        "idiomas",
        "percursos",
        "progresso",
        "config",
      ],
      "Estudo, Materiais, Metas and Configurações last",
    );
    assert.equal(links.at(-1)?.getAttribute("data-menu-id"), "config");

    const revisoes = links.find((link) => link.getAttribute("data-menu-id") === "revisoes");
    assert.ok(revisoes);
    const badge = byClass(revisoes, "menu-badge")[0];
    assert.ok(badge, "Revisões carries a due-count badge");
    assert.equal(badge.textContent, "2");
    assert.equal(badge.hidden, false);

    const tutorName = page.dom.document.getElementById("menu-tutor-name");
    const tutorState = page.dom.document.getElementById("menu-tutor-state");
    assert.equal(tutorName?.textContent, "Tutor: Kimi K3");
    assert.equal(tutorState?.hidden, true, "a ready tutor has no extra state");
    const footer = byClass(page.menu, "menu-footer")[0];
    assert.ok(footer);
    assert.ok(
      allNodes(footer).some((node) => node.id === "theme-toggle"),
      "theme toggle stays in the menu footer",
    );
    assert.ok(
      allNodes(footer).some((node) => node.id === "connection" && node.classList.contains("connection-dot")),
      "the connection is a dot with a tooltip in the menu footer",
    );
    assert.ok(["conectando…", "conectado"].includes(page.connection.title), "connection dot carries a tooltip");

    const header = (await import(HEADER_URL)) as HeaderModule;
    assert.equal(header.tutorLineText(CATALOG, null), "Tutor: Kimi K3");
    assert.match(header.tutorLineText(CATALOG, "sem saldo"), /sem saldo/);
    assert.match(header.tutorLineText(CATALOG, "401 unauthorized"), /chave recusada/);
    assert.match(header.tutorLineText(null, null), /carregando/);

    assert.match(css, /--menu-width:\s*220px/);
    const selected = /\.menu-link\[aria-current="page"\]\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    assert.match(selected, /background:\s*var\(--hover\)/);
    assert.match(selected, /font-weight:\s*600/);
    assert.doesNotMatch(selected, /border-left:\s*[1-9]/);
  });

  it("navigating between areas keeps the wordmark, the groups, the badge and the tutor line, and moves aria-current", async () => {
    const page = await bootPage({ reviewDue: 2 });
    const steps: [string, string][] = [
      ["#/inicio", "inicio"],
      ["#/biblioteca", "biblioteca"],
      ["#/estudar", "estudar"],
      ["#/config", "config"],
    ];
    for (const [hash, activeId] of steps) {
      navigate(page.dom, hash);
      await settle();
      assert.deepEqual(
        byClass(page.menu, "menu-group-label").map((node) => node.textContent),
        ["Estudo", "Materiais", "Metas"],
        `${hash} keeps the three labelled groups`,
      );
      const wordmark = byClass(page.menu, "menu-wordmark")[0];
      assert.ok(wordmark, `${hash} keeps the wordmark`);
      assert.match(textOf(wordmark), /Learning?_?OS|Learning _ OS|Learning_OS/);
      const badge = byClass(page.menu, "menu-badge")[0];
      assert.ok(badge, `${hash} keeps the Revisões badge`);
      assert.equal(badge.textContent, "2");
      assert.ok(page.dom.document.getElementById("menu-tutor"), `${hash} keeps the tutor line`);
      assert.ok(page.dom.document.getElementById("connection"), `${hash} keeps the connection dot`);
      assert.equal(page.menu.contains(page.connection), true, `${hash} keeps the connection in the menu`);
      const current = allNodes(page.menu).filter((node) => node.getAttribute("aria-current") === "page");
      assert.equal(current.length, 1, `${hash} has exactly one aria-current`);
      assert.equal(current[0]?.getAttribute("data-menu-id"), activeId, `${hash} marks the active area`);
    }
  });

  it("each area starts with a serif page header and the Buscar ou pedir algo button opens the palette", async () => {
    const page = await bootPage();
    const title = page.dom.document.getElementById("page-title");
    const contextLine = page.dom.document.getElementById("page-context");
    const search = page.dom.document.getElementById("page-search");
    assert.equal(title?.textContent, "Estudar");
    assert.ok((contextLine?.textContent ?? "").length > 0);
    assert.ok(search);
    assert.match(textOf(search), /Buscar ou pedir algo/);
    assert.match(textOf(search), /Ctrl K/);

    search.dispatchEvent({ type: "click" });
    await settle();
    const bar = byClass(page.header, "command-bar")[0];
    assert.ok(bar);
    assert.equal(bar.hidden, false, "the search button opens the command bar");
    const palette = byClass(page.header, "command-palette")[0];
    assert.ok(palette, "the existing palette is attached to the command bar");
    assert.equal(palette.hidden, false, "the palette lists the commands");

    navigate(page.dom, "#/inicio");
    await settle();
    assert.equal(title?.textContent, "Início");
    assert.match(contextLine?.textContent ?? "", /plano de hoje/i);

    const css = readFileSync(CSS_URL, "utf8");
    const headerRule = /\bheader h1\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    assert.match(headerRule, /font-family:\s*var\(--font-serif\)/);
    assert.match(headerRule, /font-size:\s*var\(--text-title\)/);
    assert.match(css, /max-height:\s*88px/);
  });

  it("provider notes never reach the header and an invalid models.json does", async () => {
    const providerNote =
      "o provedor openai está no models.json mas o Pi não o listou: confira a chave (OPENAI_API_KEY) em Chaves de API";
    const invalidNote = "o arquivo models.json tem um erro na linha 4, coluna 2: Expected ',' or '}'";
    const catalog = {
      ...CATALOG,
      modelsJson: {
        path: "/home/gabriel/.pi/agent/models.json",
        issues: [
          {
            kind: "missing_provider",
            text: providerNote,
            line: null,
            column: null,
            provider: "openai",
            env: "OPENAI_API_KEY",
          },
          { kind: "invalid_json", text: invalidNote, line: 4, column: 2, provider: null, env: null },
        ],
      },
    };
    const page = await bootPage({ catalog });
    const warning = page.dom.document.getElementById("models-json-warning");
    assert.ok(warning);
    assert.equal(warning.hidden, false);
    assert.match(warning.textContent, /linha 4/);
    assert.equal(textOf(page.header).includes(providerNote), false, "a provider without a key stays out of the header");
    assert.match(textOf(page.header), /models\.json/);

    const header = (await import(HEADER_URL)) as HeaderModule;
    assert.equal(
      header.invalidModelsJsonText({
        modelsJson: {
          path: "/tmp/models.json",
          issues: [{ kind: "missing_provider", text: providerNote }],
        },
      }),
      null,
      "provider notes alone are not a header warning",
    );
  });

  it("the version banner is hidden when it has no text", async () => {
    const page = await bootPage({ version: { stale: false, launcher: false } });
    const banner = page.dom.document.getElementById("version-banner");
    assert.ok(banner);
    assert.equal(banner.hidden, true);
    assert.equal(banner.children.length, 0);
    assert.equal(banner.textContent, "");
    const css = readFileSync(CSS_URL, "utf8");
    assert.match(css, /#version-banner\[hidden\]\s*\{[^}]*display:\s*none/);
  });

  it("an area with nothing for the side column hides it and the toggle brings it back", async () => {
    const page = await bootPage();
    navigate(page.dom, "#/aprofundar");
    await settle();
    assert.equal(page.contextColumn.hidden, true, "Aprofundar has nothing for the side column");
    assert.equal(page.dom.document.body.classList.contains("context-hidden"), true);

    const toggle = page.dom.document.getElementById("context-toggle");
    assert.ok(toggle);
    toggle.dispatchEvent({ type: "click" });
    await settle();
    assert.equal(page.contextColumn.hidden, false, "the header toggle shows the column again");
    assert.equal(page.localStorage.getItem("learning-os.context-column.aprofundar"), "visible");

    navigate(page.dom, "#/inicio");
    await settle();
    assert.equal(page.contextColumn.hidden, true, "Início has its own remembered choice");
    navigate(page.dom, "#/aprofundar");
    await settle();
    assert.equal(page.contextColumn.hidden, false, "the per-area choice survives navigation");

    const context = (await import(CONTEXT_URL)) as ContextModule;
    const throwingStorage = {
      getItem(): string | null {
        throw new Error("storage disabled");
      },
      setItem(): void {
        throw new Error("storage disabled");
      },
    };
    assert.equal(context.readContextColumnChoice(throwingStorage, "inicio"), null);
    assert.equal(context.writeContextColumnChoice(throwingStorage, "inicio", true), false);
    assert.equal(context.contextColumnUseful("inicio", {}), false);
  });

  it("with a training in progress the side column points to it", async () => {
    const context = (await import(CONTEXT_URL)) as ContextModule;
    const plain = context.plainContextForArea("inicio", { trainingInProgress: true });
    assert.equal(plain.lines[0], "há um treino em andamento em Concursos");
    assert.deepEqual(
      plain.actions?.map((action) => action.label),
      ["continuar treino", "encerrar"],
    );
    assert.equal(context.contextColumnUseful("inicio", { trainingInProgress: true }), true);

    const dom = createDom({ href: PAGE_HREF, hash: "#/inicio" });
    const container = dom.document.createElement("div");
    const commands: string[] = [];
    context.renderContextColumn(
      container,
      "inicio",
      { trainingInProgress: true, onCommand: (command: string) => commands.push(command) },
      dom.document,
    );
    assert.match(textOf(container), /há um treino em andamento em Concursos/);
    byText(container, "continuar treino")?.dispatchEvent({ type: "click" });
    byText(container, "encerrar")?.dispatchEvent({ type: "click" });
    assert.deepEqual(commands, ["/exam next", "/exam submit"]);

    const activity = {
      key: "diagnostic:treino-1",
      marker: "diagnostic:treino-1:0:",
      at: Date.now(),
    };
    const page = await bootPage({
      diagnostic: true,
      storage: { "learning-os.session-activity": JSON.stringify(activity) },
    });
    navigate(page.dom, "#/inicio");
    await settle();
    assert.equal(page.contextColumn.hidden, false, "the training makes the side column useful");
    assert.match(textOf(page.contextColumn), /há um treino em andamento em Concursos/);
    assert.ok(byText(page.contextColumn, "continuar treino"));
    assert.ok(byText(page.contextColumn, "encerrar"));
  });

  it("notices from an earlier Pi session are not replayed on reload", async () => {
    const message = "o modelo escolhido (moonshot/kimi-k3) ainda não está disponível; confira a chave em Configurações";
    const first = await bootPage();
    const stream = (await import(STREAM_URL)) as StreamModule;
    const key = stream.noticeSeenKey(message);
    pageStream()?.emit("model_notice", { message });
    await settle();
    assert.match(textOf(first.conversation), /ainda não está disponível/);
    const marker = first.localStorage.getItem(key);
    assert.equal(marker, "1", "the shown notice is remembered for this browser session");

    const second = await bootPage({ storage: { [key]: marker ?? "1" } });
    pageStream()?.emit("model_notice", { message });
    await settle();
    assert.equal(
      textOf(second.conversation).includes("ainda não está disponível"),
      false,
      "the reload does not replay the old notice",
    );
  });

  it("409 and 423 view answers are states, not console errors", async () => {
    const logged: unknown[][] = [];
    const originalError = console.error;
    console.error = (...args: unknown[]) => {
      logged.push(args);
    };
    try {
      const page = await bootPage({
        statuses: {
          "/api/view/exam.current": 409,
          "/api/view/study.current": 409,
          "/api/view/caderno": 423,
        },
      });
      navigate(page.dom, "#/caderno");
      await settle();
      assert.match(textOf(page.areaBody), /O caderno está fechado durante a tentativa/);
      assert.deepEqual(logged, [], "409 and 423 are expected states");
    } finally {
      console.error = originalError;
    }
  });

  it("the shell passes the design rules", async () => {
    const page = await bootPage();
    assert.doesNotThrow(() => assertDesignRules(page.menu, { area: "shell menu" }));
    assert.doesNotThrow(() => assertDesignRules(page.header, { area: "shell header" }));
    assert.doesNotThrow(() => assertDesignRules(page.contextColumn, { area: "shell context" }));
    navigate(page.dom, "#/inicio");
    await settle();
    assert.doesNotThrow(() => assertDesignRules(page.menu, { area: "shell menu" }));
    assert.doesNotThrow(() => assertDesignRules(page.header, { area: "shell header" }));
    assert.doesNotThrow(() => assertDesignRules(page.contextColumn, { area: "shell context" }));
  });
});
