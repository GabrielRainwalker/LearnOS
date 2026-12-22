/**
 * S-256 — the shared shell polish: one Contexto toggle, the whole subtitle,
 * the side column only when it has its own content, a not-found page and the
 * Atalhos strip without raw commands.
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
  type ShimEvent,
  type ShimFetch,
  type ShimResponse,
} from "./dom-shim.ts";

interface MenuEntry {
  id: string;
  label: string;
  href: string;
}

interface AppModule {
  MENU: MenuEntry[];
}

interface BootedPage {
  dom: DomShim;
  app: AppModule;
  menu: ShimElement;
  header: ShimElement;
  conversation: ShimElement;
  contextColumn: ShimElement;
  areaBody: ShimElement;
  areaActions: ShimElement;
  areaHeading: ShimElement;
}

const APP_URL = new URL("../../web/public/app.js", import.meta.url).href;
const CSS_URL = new URL("../../web/public/app.css", import.meta.url);
const PAGE_HREF = "http://127.0.0.1:9/?t=shell-polish";
let bootCount = 0;

const CATALOG = {
  current: { provider: "moonshot", id: "kimi-k3" },
  default: { provider: "moonshot", id: "kimi-k3" },
  providers: [{ id: "moonshot", label: "Moonshot AI", keyConfigured: true, keyHint: "…1234" }],
  models: [{ provider: "moonshot", id: "kimi-k3", label: "Kimi K3", name: "Kimi K3" }],
  routine: {},
  backups: {},
  sync: {},
  budget: {},
  profiles: {},
  featured: [],
};

const INICIO_VIEW = {
  greeting: "Olá, Gabriel",
  dateLabel: "quarta, 9 de dezembro",
  routine: { label: "Rotina padrão" },
  plannedMinutes: 25,
  plan: [],
  onboarding: { dismissed: true, steps: [] },
  actions: [],
  week: [],
};

const PROVAS_VIEW = {
  area: "provas.perfis",
  profiles: [],
  concursoProfiles: [],
  selectedProfileId: null,
  actions: [],
};

const MATERIALS_VIEW = {
  area: "materials",
  closed: false,
  disciplines: [],
  sources: [],
  gaps: [],
  syntheses: [],
  videoCount: 0,
  actions: [],
};

interface PageOptions {
  hash?: string;
  widget?: { widget?: string[]; status?: string | null };
  reviews?: Record<string, unknown>;
}

function reply(status: number, payload: unknown): ShimResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  };
}

function reviewsView(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    area: "reviews",
    disciplines: [],
    due: [
      {
        targetId: "alvo-1",
        question: "O que diz a Lei de Bragg?",
        statement: "Lei de Bragg",
        dueAt: "2026-12-14T20:00:00.000Z",
        retrievals: 1,
        actions: [],
        materialId: null,
        materialTitle: "Material",
        chapter: null,
        concurso: null,
        discipline: null,
      },
    ],
    routine: null,
    actions: [
      { label: "recuperar", command: "/retrieve" },
      { label: "rotina", command: "/routine" },
      { label: "próximo", command: "/next" },
      { label: "biblioteca", command: "/library" },
      { label: "cobertura", command: "/coverage" },
      { label: "família nova", command: "/familia-sem-mapa" },
    ],
    ...overrides,
  };
}

function element(doc: ShimDocument, tag: string, id?: string): ShimElement {
  const node = doc.createElement(tag);
  if (id !== undefined) node.id = id;
  return node;
}

function buildShell(doc: ShimDocument): {
  menu: ShimElement;
  header: ShimElement;
  conversation: ShimElement;
  contextColumn: ShimElement;
  areaBody: ShimElement;
  areaActions: ShimElement;
  areaHeading: ShimElement;
} {
  const menu = element(doc, "nav", "menu");
  const header = element(doc, "header");
  // The real index.html ships the Contexto toggle; boot must not add another.
  const contextToggle = element(doc, "button");
  contextToggle.id = "context-toggle";
  contextToggle.className = "btn btn--quiet context-toggle";
  contextToggle.textContent = "Contexto";
  contextToggle.setAttribute("type", "button");
  header.append(contextToggle);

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
  return { menu, header, conversation, contextColumn, areaBody, areaActions, areaHeading };
}

async function settle(): Promise<void> {
  for (let step = 0; step < 40; step += 1) await new Promise<void>((resolve) => setImmediate(resolve));
}

async function bootPage(options: PageOptions = {}): Promise<BootedPage> {
  const hash = options.hash ?? "#/estudar";
  const dom = createDom({ href: PAGE_HREF, hash });
  const refs = buildShell(dom.document);
  const reviews = options.reviews ?? reviewsView();
  const widgetPayload = options.widget ?? { widget: [], status: null };
  const fetchStub: ShimFetch = async (input) => {
    const url = new URL(typeof input === "string" ? input : input.href, PAGE_HREF);
    const path = url.pathname;
    if (path === "/api/config/models") return reply(200, CATALOG);
    if (path === "/api/config/features") return reply(200, { features: [] });
    if (path === "/api/widget") return reply(200, widgetPayload);
    if (path === "/api/version") return reply(200, { stale: false, launcher: false });
    if (path === "/api/ui-pending") return reply(200, { dialogs: [] });
    if (path === "/api/commands") return reply(200, { commands: [{ name: "study", description: "estudar" }] });
    if (path === "/api/view/reviews") return reply(200, reviews);
    if (path === "/api/view/inicio") return reply(200, INICIO_VIEW);
    if (path === "/api/view/materials") return reply(200, MATERIALS_VIEW);
    if (path === "/api/view/provas.perfis") return reply(200, PROVAS_VIEW);
    if (path === "/api/view/disciplines") {
      return reply(200, { area: "disciplines", disciplines: [], courses: [], actions: [] });
    }
    if (path === "/api/view/progress") {
      return reply(200, {
        area: "progress",
        estudo: [],
        concursos: [],
        provas: {},
        recurrences: [],
        gaps: [],
        portfolio: { counts: [], closed: [] },
        usage: {},
        actions: [],
      });
    }
    if (path === "/api/view/idiomas") {
      return reply(200, {
        area: "idiomas",
        languages: [],
        selected: null,
        session: [],
        vocabulary: { due: 0, words: [] },
        actions: [],
      });
    }
    if (path === "/api/view/caderno") return reply(200, { notes: [], targets: [], query: "", targetId: "" });
    if (path === "/api/view/config.rotina") return reply(200, {});
    if (path === "/api/input") return reply(200, {});
    if (path === "/api/scan") return reply(404, {});
    if (path === "/api/view/study.current") return reply(404, {});
    if (path === "/api/view/exam.current") return reply(404, {});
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
    ...refs,
  };
}

function allNodes(root: ShimElement | null): ShimElement[] {
  if (root === null) return [];
  return [root, ...root.children.flatMap((child) => allNodes(child))];
}

function byClass(root: ShimElement | null, className: string): ShimElement[] {
  return allNodes(root).filter((node) => node.className.split(/\s+/).includes(className));
}

function textOf(root: ShimElement | null): string {
  if (root === null) return "";
  return [root.textContent, ...root.children.map((child) => textOf(child))].filter((part) => part.length > 0).join(" ");
}

function navigate(dom: DomShim, hash: string): void {
  dom.window.location.hash = hash;
  dom.window.dispatchEvent({ type: "hashchange" });
}

function buttonsIn(root: ShimElement | null): ShimElement[] {
  return allNodes(root).filter((node) => node.tag.toLowerCase() === "button");
}

function cssRule(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  assert.ok(match, `missing ${selector} in app.css`);
  return match[1] ?? "";
}

describe("S-256 — shell polish", () => {
  it("the header holds exactly one Contexto toggle after boot and after navigating through every area", async () => {
    const page = await bootPage();
    const toggles = () => allNodes(page.dom.document.body).filter((node) => node.id === "context-toggle");
    assert.equal(toggles().length, 1, "exactly one Contexto toggle after boot");
    for (const entry of page.app.MENU) {
      navigate(page.dom, entry.href);
      await settle();
      assert.equal(toggles().length, 1, `exactly one Contexto toggle after opening ${entry.id}`);
    }
  });

  it("the header does not show the command-bar toggle; Ctrl K still opens the palette", async () => {
    const page = await bootPage();
    const shownToggles = byClass(page.header, "command-toggle").filter((node) => node.hidden !== true);
    assert.deepEqual(shownToggles, [], "no command-bar toggle is shown in the header");
    const bar = byClass(page.header, "command-bar")[0];
    assert.ok(bar, "the header keeps the command bar closed by default");
    assert.equal(bar.hidden, true);
    const event = {
      type: "keydown",
      key: "k",
      ctrlKey: true,
      preventDefault: () => undefined,
    } as unknown as ShimEvent;
    page.dom.document.dispatchEvent(event);
    await settle();
    assert.equal(bar.hidden, false, "Ctrl K opens the command bar");
    const palette = byClass(page.header, "command-palette")[0];
    assert.ok(palette, "the palette is attached to the command bar");
    assert.equal(palette.hidden, false, "Ctrl K also opens the palette list");
  });

  it("the area description is rendered whole, with no ellipsis or text-overflow", async () => {
    const page = await bootPage({ hash: "#/config" });
    const contextLine = page.dom.document.getElementById("page-context");
    assert.ok(contextLine);
    assert.equal(
      contextLine.textContent,
      "Modelo, chaves, rotina, lembretes, backups e limites de orçamento.",
      "the header keeps the whole area description",
    );
    const rule = cssRule(readFileSync(CSS_URL, "utf8"), ".page-context");
    assert.match(rule, /font-size:\s*var\(--text-ui\)/, "the subtitle uses the body text size");
    assert.match(rule, /grid-row:\s*2/, "the subtitle wraps on its own line under the title");
    assert.match(rule, /white-space:\s*normal/, "the subtitle wraps instead of clipping");
    assert.doesNotMatch(rule, /text-overflow/, "no ellipsis truncates the subtitle");
  });

  it("the side column starts collapsed when the area context only repeats the description", async () => {
    const page = await bootPage({ hash: "#/inicio" });
    assert.equal(page.contextColumn.hidden, true, "the side column starts collapsed");
    assert.equal(page.dom.document.body.classList.contains("context-hidden"), true);
  });

  it("the side column starts open in Estudar when it has a next step", async () => {
    const page = await bootPage({
      hash: "#/estudar",
      widget: { widget: ["NOW   Difração de Bragg"], status: "fase=Target · fonte=visible" },
    });
    assert.equal(page.contextColumn.hidden, false, "Estudar's next step keeps the side column open");
    assert.match(textOf(page.contextColumn), /Próximo passo/);
  });

  it("an unknown hash shows Página não encontrada with a link to Início", async () => {
    const page = await bootPage({ hash: "#/estudar" });
    navigate(page.dom, "#/configuracoes");
    await settle();
    assert.equal(page.dom.document.getElementById("page-title")?.textContent, "Página não encontrada");
    assert.equal(
      byClass(page.header, "session-back")[0]?.hidden,
      true,
      "the not-found page hides the session back button",
    );
    assert.match(textOf(page.areaBody), /Esse endereço não existe no Learning_OS\./);
    const link = allNodes(page.areaBody).find(
      (node) => node.tag.toLowerCase() === "a" && node.textContent === "Ir para o Início",
    );
    assert.ok(link, "the not-found page has a link to Início");
    assert.equal(link.getAttribute("href"), "#/inicio");

    navigate(page.dom, "#/provas");
    await settle();
    assert.equal(page.dom.document.getElementById("page-title")?.textContent, "Concursos");
  });

  it("an area action is not painted when the body already has a control for the same command", async () => {
    const page = await bootPage({ hash: "#/revisoes", reviews: reviewsView() });
    const bodyCommands = allNodes(page.areaBody)
      .map((node) => node.getAttribute("data-command"))
      .filter((value): value is string => typeof value === "string");
    assert.ok(bodyCommands.includes("retrieve"), "the body already shows the retrieve control");
    const labels = buttonsIn(page.areaActions).map((button) => button.textContent);
    assert.equal(labels.includes("recuperar"), false, "the duplicate retrieve action is not painted");
    assert.equal(
      buttonsIn(page.areaActions).some((button) => button.getAttribute("data-command") === "retrieve"),
      false,
    );
  });

  it("area actions use the human label map and unknown families are not painted", async () => {
    const page = await bootPage({ hash: "#/revisoes", reviews: reviewsView() });
    assert.deepEqual(
      buttonsIn(page.areaActions).map((button) => button.textContent),
      ["Abrir a rotina", "Ver o próximo passo", "Abrir a Biblioteca", "Ver a cobertura"],
    );
    assert.match(textOf(page.areaActions), /Atalhos/);
    assert.equal(textOf(page.areaActions).includes("família nova"), false);
  });

  it("the Atalhos strip is hidden when no action is left", async () => {
    const page = await bootPage({
      hash: "#/revisoes",
      reviews: reviewsView({ actions: [{ label: "família nova", command: "/familia-sem-mapa" }] }),
    });
    assert.equal(page.areaActions.hidden, true);
    assert.equal(buttonsIn(page.areaActions).length, 0);
    assert.doesNotMatch(textOf(page.areaActions), /Atalhos/);
  });
});
