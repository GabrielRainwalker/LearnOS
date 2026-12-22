/**
 * S-187 — design pass 2.
 *
 * Gabriel's review ("está bem cru") and the planner's screenshots: each control
 * only where it is needed, a model picker like a spreadsheet cell, no words run
 * together, thumbnails instead of figure ids, a context column that matches the
 * area, transient toasts and a theme that survives navigation and reload.
 *
 * The page is booted once against the browser-like DOM shim (S-178), the same
 * way `areas-smoke.test.ts` does, so the composer, the header command bar and
 * the running controls are asserted on the real wiring and not on a copy.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { before, describe, it } from "node:test";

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

interface MenuEntry {
  id: string;
  label: string;
  href: string;
}

interface ContestState {
  messages: { createdAt?: number; text?: string }[];
  toasts: { id: number; createdAt?: number; message: string; type: string }[];
}

interface AppModule {
  MENU: MenuEntry[];
  TOAST_TTL_MS: number;
  initialState(): ContestState & Record<string, unknown>;
  reduce(state: unknown, event: unknown): ContestState & Record<string, unknown>;
  applyPiRecord(state: unknown, record: unknown): ContestState & Record<string, unknown>;
  dismissToast(state: unknown, id: number): ContestState & Record<string, unknown>;
  expireToasts(state: unknown, now?: number): ContestState & Record<string, unknown>;
  contextForArea(area: string, state?: Record<string, unknown>): { title: string; lines: string[] };
  renderContextColumn(container: ShimElement, area: string, state: Record<string, unknown>, doc: ShimDocument): unknown;
  applyInitialTheme(doc?: ShimDocument): string;
  storedThemeChoice(doc?: ShimDocument): string;
  renderModelPicker(
    container: ShimElement,
    catalog: unknown,
    documentRef: ShimDocument,
    handlers?: Record<string, unknown>,
  ): {
    groups: { id: string }[];
    open(): void;
    close(): void;
    choose(provider: string, id: string): ShimElement | null;
    isOpen(): boolean;
  };
}

const APP_URL = new URL("../../web/public/app.js", import.meta.url).href;
const ESTUDAR_URL = new URL("../../web/public/areas/estudar.js", import.meta.url).href;
const IDIOMAS_URL = new URL("../../web/public/areas/idiomas.js", import.meta.url).href;
const INICIO_URL = new URL("../../web/public/areas/inicio.js", import.meta.url).href;
const PROGRESSO_URL = new URL("../../web/public/areas/progresso.js", import.meta.url).href;
const BIBLIOTECA_URL = new URL("../../web/public/areas/biblioteca.js", import.meta.url).href;

const PAGE_HREF = "http://127.0.0.1:9/?t=design-pass-2";

let dom: DomShim;
let app: AppModule;
const scanEnabled = true;
let header: ShimElement;
let conversation: ShimElement;
let widgetSection: ShimElement;
let toasts: ShimElement;
let connection: ShimElement;
let footer: ShimElement;
let inputForm: ShimElement;
let textarea: ShimElement;
let contextColumn: ShimElement;
let areaView: ShimElement;
let areaBody: ShimElement;

function reply(status: number, payload: unknown): ShimResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  };
}

const CATALOG = {
  current: { provider: "moonshot", id: "kimi-k3" },
  default: { provider: "moonshot", id: "kimi-k3" },
  providers: [
    { id: "moonshot", label: "Moonshot AI", keyConfigured: true, keyHint: "…1234", env: "MOONSHOT_API_KEY" },
    { id: "openrouter", label: "OpenRouter", keyConfigured: false, keyHint: null, env: "OPENROUTER_API_KEY" },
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
    { provider: "openrouter", id: "llama-3", label: "Llama 3", reasoning: false, input: ["text"] },
  ],
  routine: {},
  backups: {},
  sync: {},
  budget: {},
  profiles: {},
  featured: [],
};

const VIEWS: Record<string, unknown> = {
  "/api/view/inicio": {
    greeting: "Olá, Gabriel",
    dateLabel: "quarta, 9 de dezembro",
    routine: { label: "Rotina padrão" },
    plannedMinutes: 25,
    plan: [{ kind: "review", label: "Revisão de Bragg", minutes: 25, command: "/retrieve" }],
    onboarding: { dismissed: true, steps: [] },
    actions: [],
    week: [],
  },
  "/api/view/library": {
    area: "library",
    closed: false,
    disciplines: ["Física"],
    sources: [],
    gaps: [],
    syntheses: [],
    videoCount: 0,
    actions: [],
  },
  "/api/view/progress": {
    area: "progress",
    estudo: [],
    concursos: [],
    provas: {},
    recurrences: [],
    gaps: [],
    portfolio: { counts: [], closed: [] },
    usage: {},
  },
  "/api/view/reviews": { area: "reviews", disciplines: [], due: [], routine: null },
  "/api/view/disciplines": { area: "disciplines", disciplines: [], courses: [] },
  "/api/view/idiomas": {
    languages: [{ id: "en", label: "Inglês" }],
    selected: "en",
    session: [],
    vocabulary: { due: 0, words: [] },
  },
  "/api/view/aprofundar": { selected: null, subjects: [], sources: [], candidates: [], synthesis: null, actions: [] },
  "/api/view/caderno": { notes: [], targets: [], query: "", targetId: "" },
  "/api/view/provas.perfis": {
    area: "provas.perfis",
    profiles: [],
    concursoProfiles: [],
    selectedProfileId: null,
    actions: [],
  },
  "/api/view/config.rotina": {},
};

const fetchStub: ShimFetch = async (input) => {
  const url = new URL(typeof input === "string" ? input : input.href, PAGE_HREF);
  const view = VIEWS[url.pathname];
  if (view !== undefined) return reply(200, view);
  if (url.pathname === "/api/config/models") return reply(200, CATALOG);
  if (url.pathname === "/api/config/features") return reply(200, { features: [] });
  if (url.pathname === "/api/widget") return reply(200, { widget: [], status: null });
  if (url.pathname === "/api/input") return reply(200, {});
  if (url.pathname === "/api/commands") return reply(200, { commands: [{ name: "study", description: "estudar" }] });
  if (url.pathname === "/api/ui-pending") return reply(200, { dialogs: [] });
  if (url.pathname === "/api/scan") return scanEnabled ? reply(200, {}) : reply(404, {});
  if (url.pathname === "/api/view/exam.current") return reply(404, {});
  if (url.pathname === "/api/view/study.current") return reply(404, {});
  return reply(404, {});
};

function element(doc: ShimDocument, tag: string, id?: string): ShimElement {
  const node = doc.createElement(tag);
  if (id !== undefined) node.id = id;
  return node;
}

/** The index.html skeleton `boot()` looks up by id. */
function buildShell(doc: ShimDocument): void {
  header = element(doc, "header");
  connection = element(doc, "span", "connection");
  header.append(connection);

  conversation = element(doc, "section", "conversation");
  widgetSection = element(doc, "section", "widget");
  const widget = element(doc, "div", "widget-lines");
  widget.id = "widget";
  widgetSection.append(widget);
  toasts = element(doc, "div", "toasts");

  footer = element(doc, "footer");
  inputForm = element(doc, "form", "input-form");
  textarea = element(doc, "textarea", "text");
  const send = doc.createElement("button");
  send.type = "submit";
  send.textContent = "Enviar";
  inputForm.append(textarea, send);
  footer.append(inputForm);

  contextColumn = element(doc, "div", "context-column");
  contextColumn.append(widgetSection, toasts);

  areaView = element(doc, "section", "area-view");
  areaView.hidden = true;
  const areaHeading = element(doc, "h2", "area-title");
  areaBody = element(doc, "div", "area-body");
  const areaActions = element(doc, "div", "area-actions");
  areaView.append(areaHeading, areaBody, areaActions);

  const main = element(doc, "main");
  main.append(conversation, areaView);
  doc.body.append(header, main, footer, contextColumn);
}

async function settle(): Promise<void> {
  for (let step = 0; step < 30; step += 1) await new Promise<void>((resolve) => setImmediate(resolve));
}

function navigate(hash: string): void {
  dom.window.location.hash = hash;
  dom.window.dispatchEvent({ type: "hashchange" });
}

function pageStream(): ShimEventSource | undefined {
  return ShimEventSource.instances.find((stream) => stream.url.includes("/api/events"));
}

function allNodes(root: ShimElement | null): ShimElement[] {
  if (root === null) return [];
  return [root, ...root.children.flatMap((child) => allNodes(child))];
}

function byClass(root: ShimElement | null, className: string): ShimElement[] {
  return allNodes(root).filter((node) => node.className.split(/\s+/).includes(className));
}

function byText(root: ShimElement | null, label: string): ShimElement | undefined {
  return allNodes(root).find((node) => node.textContent === label);
}

before(async () => {
  const created = createDom({ href: PAGE_HREF, hash: "#/estudar", fetch: fetchStub });
  dom = created;
  buildShell(dom.document);
  installDom(dom);
  app = (await import(APP_URL)) as AppModule;
  await settle();
});

describe("S-187 — design pass 2", () => {
  it("the composer exists only in Estudar and other areas open a command bar on demand", async () => {
    assert.equal(app.MENU.length > 0, true);
    assert.equal(inputForm.hidden, false, "Estudar keeps the composer");
    assert.equal(footer.hidden, false);

    navigate("#/inicio");
    await settle();
    assert.equal(inputForm.hidden, true, "Início hides the composer");
    assert.equal(footer.hidden, true, "Início hides the composer footer");

    const bar = byClass(header, "command-bar")[0];
    assert.ok(bar, "the header builds a command bar");
    assert.equal(bar.hidden, true, "the command bar is closed by default");
    const toggle = byClass(header, "command-toggle")[0];
    assert.ok(toggle, "the header offers a small '/' button");
    toggle.dispatchEvent({ type: "click" });
    assert.equal(bar.hidden, false, "the '/' button opens the command bar");
    toggle.dispatchEvent({ type: "click" });
    assert.equal(bar.hidden, true, "and closes it again");

    navigate("#/estudar");
    await settle();
    assert.equal(inputForm.hidden, false, "back in Estudar the composer returns");
    assert.equal(bar.hidden, true, "the command bar closes with the area");
    assert.equal(toggle.hidden, true, "Estudar does not need the '/' button");
  });

  it("Digitalizar lives in the plus menu and Cancelar shows only while running", async () => {
    assert.equal(inputForm.hidden, false);
    assert.equal(byText(inputForm, "Digitalizar"), undefined, "the old Digitalizar button left the composer");

    const plus = byClass(inputForm, "composer-plus")[0];
    assert.ok(plus, "the composer has a plus button");
    const menu = byClass(inputForm, "composer-plus-menu")[0];
    assert.ok(menu, "the plus button owns a menu");
    assert.equal(menu.hidden, true, "the menu starts closed");
    plus.dispatchEvent({ type: "click" });
    assert.equal(menu.hidden, false);
    const scan = byText(menu, "Anexar foto ou scan");
    assert.ok(scan, "the scan entry lives inside the plus menu");

    // The entry follows the scan feature, exactly like the old button did.
    const estudar = (await import(ESTUDAR_URL)) as {
      renderComposerExtras(
        doc: ShimDocument,
        handlers?: Record<string, unknown>,
      ): ShimElement & {
        scan: ShimElement;
        setScanEnabled(enabled: boolean): void;
      };
    };
    const off = estudar.renderComposerExtras(dom.document, {});
    off.setScanEnabled(false);
    assert.equal(off.scan.hidden, true, "scan entry hidden while the feature is off");
    off.setScanEnabled(true);
    assert.equal(off.scan.hidden, false);

    const cancel = byClass(inputForm, "cancel-run")[0];
    assert.ok(cancel, "the composer has a Cancelar control");
    assert.equal(cancel.hidden, true, "nothing runs at rest");
    textarea.value = "/study bragg";
    inputForm.dispatchEvent({ type: "submit", preventDefault: () => undefined });
    await settle();
    assert.equal(cancel.hidden, false, "Cancelar appears while the turn runs");
    pageStream()?.emit("pi", { type: "agent_settled" });
    await settle();
    assert.equal(cancel.hidden, true, "agent_settled hides Cancelar again");
  });

  it("the model picker groups by provider and opens the key field for a provider without a key", async () => {
    const container = dom.document.createElement("div");
    const saved: { provider: string; value: string }[] = [];
    const applied: { provider: string; modelId: string }[] = [];
    const picker = app.renderModelPicker(container, CATALOG, dom.document, {
      apply: (choice: { provider: string; modelId: string }) => {
        applied.push(choice);
      },
      key: {
        save: async (provider: string, value: string) => {
          saved.push({ provider, value });
          return { keyHint: "…9999" };
        },
      },
    });

    const current = byClass(container, "combobox__current")[0];
    assert.ok(current, "the closed picker is one field");
    assert.match(current.textContent, /Kimi K3/);
    assert.match(current.textContent, /Moonshot AI/);
    assert.match(current.textContent, /lê imagem/);
    assert.match(current.textContent, /US\$ 3 \/ US\$ 15 por 1M/);
    assert.equal(/moonshotai moonshotai/i.test(current.textContent), false, "the provider is never printed twice");
    assert.equal(/moonshot moonshot/i.test(current.textContent), false);

    const panel = byClass(container, "combobox__panel")[0];
    assert.ok(panel);
    assert.equal(panel.hidden, true, "the list starts closed");
    picker.open();
    assert.equal(panel.hidden, false, "clicking the field opens the list");

    const headings = byClass(container, "combobox__group-title").map((node) => node.textContent);
    assert.ok(headings.includes("Moonshot AI"), "a provider with a key is a group on top");
    assert.ok(headings.includes("outros provedores"), "the other providers are collapsed under one label");
    const others = byClass(container, "combobox__others")[0];
    assert.ok(others, "the others section is a collapsed details element");
    assert.equal(others.open, false);
    assert.match(others.textContent, /Llama 3/);

    assert.match(container.textContent, /sem preço/, "an unpriced model says so instead of inventing a number");

    const editor = picker.choose("openrouter", "llama-3");
    assert.ok(editor, "choosing a model of a provider without a key opens its key field right below");
    assert.match(container.textContent, /Chave de OpenRouter/);
    assert.match(container.textContent, /Salvar e usar/);
    assert.equal(panel.hidden, false, "the picker stays open for the key");
    assert.deepEqual(saved, [], "nothing is saved before the learner types");
    assert.deepEqual(applied, [], "nothing is applied before the key is saved");

    picker.choose("moonshot", "kimi-k3");
    assert.equal(picker.isOpen(), false, "a model with a key closes the list");
  });

  it("no area renders two text nodes from different elements touching without a separator", async () => {
    const biblioteca = (await import(BIBLIOTECA_URL)) as {
      renderLibrary(view: unknown, body: ShimElement, onCommand: () => void, options?: unknown): void;
    };
    const progresso = (await import(PROGRESSO_URL)) as {
      renderProgress(view: unknown, body: ShimElement, onCommand?: () => void, deps?: unknown): void;
    };
    const idiomas = (await import(IDIOMAS_URL)) as {
      renderIdiomas(view: unknown, body: ShimElement, onCommand: () => void, doc?: ShimDocument): void;
    };
    const inicio = (await import(INICIO_URL)) as {
      renderInicio(
        view: unknown,
        body: ShimElement,
        onCommand: () => void,
        doc?: ShimDocument,
        options?: unknown,
      ): void;
    };
    const estudar = (await import(ESTUDAR_URL)) as {
      renderFim(view: unknown, body: ShimElement, doc: ShimDocument, onCommand: () => void): void;
    };

    const bodies: { area: string; body: ShimElement }[] = [];

    const library = dom.document.createElement("div");
    biblioteca.renderLibrary(LIBRARY_VIEW, library, () => {}, {
      figureUrl: (assetId: string) => `/api/figure/${assetId}`,
    });
    bodies.push({ area: "biblioteca", body: library });

    dom.window.location.hash = "#/progresso";
    const progress = dom.document.createElement("div");
    progresso.renderProgress(PROGRESS_VIEW, progress, () => {});
    bodies.push({ area: "progresso", body: progress });

    dom.window.location.hash = "#/idiomas";
    const languages = dom.document.createElement("div");
    idiomas.renderIdiomas(IDIOMAS_VIEW, languages, () => {}, dom.document);
    bodies.push({ area: "idiomas", body: languages });
    assert.equal(byClass(languages, "tabs").length, 1, "Idiomas uses the S-176 tabs component");
    assert.equal(byClass(languages, "tab").length, 5, "the five Idiomas sections are tabs");
    assert.ok(byClass(languages, "idiomas-facts").length > 0, "vocabulary is a label/value row");
    assert.equal(byClass(progress, "progress-overview-summary").length, 1, "Visão geral has its summary line");

    const home = dom.document.createElement("div");
    inicio.renderInicio(INICIO_VIEW, home, () => {}, dom.document, {});
    bodies.push({ area: "inicio", body: home });

    const end = dom.document.createElement("div");
    estudar.renderFim(FIM_VIEW, end, dom.document, () => {});
    bodies.push({ area: "estudar (fim)", body: end });

    for (const { area, body } of bodies) assertNoRunTogether(area, body);
  });

  it("Biblioteca shows figures as thumbnails and chapter labels with one number", async () => {
    const biblioteca = (await import(BIBLIOTECA_URL)) as {
      renderLibrary(view: unknown, body: ShimElement, onCommand: () => void, options?: unknown): ShimElement;
    };
    const body = dom.document.createElement("div");
    biblioteca.renderLibrary(LIBRARY_VIEW, body, () => {}, {
      figureUrl: (assetId: string) => `/api/figure/${assetId}`,
    });

    const figures = byClass(body, "library-figures")[0];
    assert.ok(figures, "the figures are a collapsed section");
    assert.equal(figures.tag.toLowerCase(), "details");
    assert.equal(figures.open, false);
    const summary = byClass(figures, "library-figures-title")[0];
    assert.equal(summary?.textContent, "22 figuras");
    const images = allNodes(figures).filter((node) => node.tag.toLowerCase() === "img");
    assert.equal(images.length, 22, "one thumbnail per figure");
    assert.equal(images[0]?.src, "/api/figure/fig-1");
    assert.equal(
      allNodes(body).some((node) => node.textContent.includes("original_source_figure")),
      false,
      "internal figure ids stay out of the learner list",
    );

    const line = byClass(body, "library-chapter-line")[0];
    assert.equal(
      line?.textContent,
      "Cap. 4 · Imperfeições nos Sólidos · p. 1–32 · 7 itens · 1 de 3 objetivos",
      "the book's own chapter number is the single number",
    );
    assert.equal(line?.textContent.includes("1. 4."), false, "the order is not printed beside the book number");
    assert.equal(line?.textContent.includes("Sólidos1"), false);
  });

  it("the context column shows the study card only during a session", async () => {
    const staleStatus = "simulado oficial · enade-ecomp-2019 · fase Target";
    const finished = app.contextForArea("inicio", { status: staleStatus, widget: ["NOW ponder-bragg"] });
    assert.equal(finished.title, "Início");
    assert.equal(
      finished.lines.some((line) => line.includes("enade-ecomp-2019")),
      false,
    );
    assert.equal(
      finished.lines.some((line) => line.includes("fase Target")),
      false,
    );

    const studying = app.contextForArea("estudar", { status: "fase=explain", widget: ["NOW bragg"] });
    assert.equal(studying.title, "Estudar");
    assert.match(studying.lines.join(" "), /fase=explain/);
    assert.match(studying.lines.join(" "), /bragg/);

    const active = app.contextForArea("inicio", { sessionActive: true, status: "fase=explain", widget: [] });
    assert.equal(active.title, "Estudar");
    assert.match(active.lines.join(" "), /fase=explain/);

    const painted = dom.document.createElement("aside");
    app.renderContextColumn(painted, "inicio", { status: staleStatus }, dom.document);
    assert.match(painted.textContent, /Início/);
    assert.equal(painted.textContent.includes("enade-ecomp-2019"), false);

    const css = readFileSync(new URL("../../web/public/app.css", import.meta.url), "utf8").replace(
      /\/\*[\s\S]*?\*\//g,
      "",
    );
    const block = /#context-column\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    assert.match(block, /overflow-x:\s*hidden/, "the context column never scrolls sideways");
    assert.match(block, /min-width:\s*0/);
  });

  it("toasts close and never stay pinned", async () => {
    assert.equal(app.TOAST_TTL_MS, 8000);
    let state = app.applyPiRecord(app.initialState(), {
      type: "extension_ui_request",
      method: "notify",
      message: "ENOENT: no such file or directory",
      notifyType: "error",
    });
    assert.equal(state.toasts.length, 1);
    const toast = state.toasts[0];
    assert.ok(toast?.createdAt, "a toast knows when it appeared");

    assert.equal(app.expireToasts(state, toast.createdAt + 7_999).toasts.length, 1, "still visible before 8 s");
    state = app.expireToasts(state, toast.createdAt + 8_000);
    assert.equal(state.toasts.length, 0, "the toast closes itself after 8 s");

    let dismissed = app.applyPiRecord(app.initialState(), {
      type: "extension_ui_request",
      method: "notify",
      message: "falha antiga",
      notifyType: "error",
    });
    dismissed = app.dismissToast(dismissed, dismissed.toasts[0]?.id ?? -1);
    assert.equal(dismissed.toasts.length, 0, "the × button closes the toast now");

    const context = app.contextForArea("inicio", dismissed);
    assert.equal(context.lines.join(" ").includes("ENOENT"), false, "an old error never becomes context");
  });

  it("theme claro holds after navigation and reload", async () => {
    dom.window.localStorage.setItem("learning-os.theme", "light");
    dom.window.matchMedia = () => ({ matches: true });
    assert.equal(app.storedThemeChoice(dom.document), "light");

    assert.equal(app.applyInitialTheme(dom.document), "light");
    assert.equal(dom.document.documentElement.getAttribute("data-theme"), "light");

    navigate("#/inicio");
    await settle();
    assert.equal(dom.document.documentElement.getAttribute("data-theme"), "light", "navigation keeps claro");

    navigate("#/estudar");
    await settle();
    assert.equal(dom.document.documentElement.getAttribute("data-theme"), "light");

    // A reload runs the startup path again; what is stored must win over the
    // system preference, never the other way round.
    dom.document.documentElement.setAttribute("data-theme", "dark");
    assert.equal(app.applyInitialTheme(dom.document), "light");
    assert.equal(dom.document.documentElement.getAttribute("data-theme"), "light");
  });
});

/* — fixtures — */

const LIBRARY_VIEW = {
  area: "library",
  closed: false,
  disciplines: ["Física"],
  sources: [
    {
      sourceId: "callister",
      title: "Callister — Ciência e Engenharia de Materiais",
      discipline: "Física",
      language: "pt",
      blocks: 40,
      figureCount: 22,
      chapterCount: 1,
      itemCount: 7,
      progress: { met: 1, total: 3 },
      figureList: Array.from({ length: 22 }, (_, index) => ({
        assetId: `fig-${index + 1}`,
        figureClass: "original_source_figure",
        file: `fig-${index + 1}.png`,
        locator: `p. ${index + 1}, fig. 1`,
      })),
      chapters: [
        {
          ord: 1,
          number: 4,
          title: "4. Imperfeições nos Sólidos",
          startPage: 1,
          endPage: 32,
          itemCount: 7,
          targetCount: 3,
          met: 1,
          targetId: "callister-cap4-reconhecer",
        },
      ],
      actions: [],
    },
  ],
  gaps: [],
  syntheses: [],
  videoCount: 0,
  actions: [],
};

const PROGRESS_VIEW = {
  area: "progress",
  estudo: [
    {
      sourceId: "callister",
      title: "Callister",
      chapters: [
        {
          ord: 1,
          title: "Imperfeições",
          byCategory: {
            reconhecer: { met: 1, total: 2 },
            aplicar: { met: 0, total: 1 },
            relacionar: { met: 0, total: 0 },
          },
        },
      ],
    },
  ],
  concursos: [],
  provas: {
    skills: [{ skill: "álgebra", accuracy: 0.5, answered: 4, lastThree: [0.5, 0.75] }],
    banks: [{ bankId: "enade", exams: 2, last: { correct: 1, total: 2 }, best: { correct: 2, total: 2 } }],
    examCount: 2,
  },
  recurrences: [],
  gaps: [],
  portfolio: { counts: [], closed: [] },
  usage: {},
  mapCourses: [],
};

const IDIOMAS_VIEW = {
  languages: [{ id: "en", label: "Inglês" }],
  selected: "en",
  addLanguageLabel: "+ adicionar idioma",
  noLookup: true,
  minutes: 20,
  streakDays: 2,
  session: [
    { kind: "vocabulary", label: "Vocabulário", detail: "0 cartão(ões) vencido(s) · 6 min", command: null },
    { kind: "reading", label: "Leitura", detail: "Tidal power · 3 perguntas · 7 min", command: "/study tidal" },
  ],
  vocabulary: {
    due: 0,
    words: [{ text: "turbine", origin: "mistake", segmentTitle: "Tidal power" }],
  },
};

const INICIO_VIEW = {
  greeting: "Olá, Gabriel",
  dateLabel: "quarta, 9 de dezembro",
  routine: { label: "Rotina padrão" },
  plannedMinutes: 30,
  plan: [{ kind: "review", label: "Revisão de Bragg", minutes: 30, command: "/retrieve" }],
  onboarding: { dismissed: true, steps: [] },
  week: [{ label: "seg", minutes: 45, note: null }],
  actions: [],
  concurso: null,
  resume: null,
  poppler: null,
  sync: null,
};

const FIM_VIEW = {
  visible: true,
  chapter: { ord: 2, title: "Cloroplastos" },
  category: "aplicar",
  correctClosed: 3,
  attemptsClosed: 4,
  slotsFilledNow: ["closed_production"],
  nextReview: "2026-12-12T19:00:00.000Z",
  errors: [],
  actions: [
    { label: "Próxima", command: "/study next" },
    { label: "Anotar no caderno", command: "/note" },
    { label: "Voltar ao início", command: "/hoje" },
  ],
};

/* — the "no words run together" oracle — */

const BLOCK_TAGS = new Set([
  "html",
  "body",
  "main",
  "header",
  "footer",
  "nav",
  "section",
  "article",
  "aside",
  "div",
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "li",
  "dl",
  "dt",
  "dd",
  "details",
  "summary",
  "table",
  "thead",
  "tbody",
  "tr",
  "td",
  "th",
  "form",
  "fieldset",
  "figure",
  "figcaption",
  "blockquote",
  "pre",
  "hr",
]);

/** Atomic inline-level boxes: their own padding/border separates them. */
const ATOMIC_TAGS = new Set([
  "button",
  "a",
  "img",
  "input",
  "select",
  "textarea",
  "iframe",
  "video",
  "audio",
  "canvas",
  "svg",
  "progress",
  "meter",
  "br",
]);

const WORD = /[\p{L}\p{N}]/u;

function assertNoRunTogether(area: string, root: ShimElement): void {
  const problems: string[] = [];
  const visit = (node: ShimElement): void => {
    let previous: string | null = null;
    for (const child of node.childNodes) {
      if (child.nodeType === 3) {
        const text = child.textContent;
        if (text.length === 0) continue;
        if (previous !== null && WORD.test(previous) && WORD.test(text[0] ?? "")) {
          problems.push(`"${previous}" + "${text.slice(0, 12)}" in ${node.tag}.${node.className}`);
        }
        previous = text[text.length - 1] ?? previous;
        continue;
      }
      const tag = child.tag.toLowerCase();
      if (ATOMIC_TAGS.has(tag)) {
        previous = null;
        continue;
      }
      if (BLOCK_TAGS.has(tag)) {
        visit(child);
        previous = null;
        continue;
      }
      const text = child.textContent;
      if (text.length > 0 && previous !== null && WORD.test(previous) && WORD.test(text[0] ?? "")) {
        problems.push(`"${previous}" + "${text.slice(0, 12)}" in ${node.tag} > ${child.tag}`);
      }
      visit(child);
      previous = text.length > 0 ? (text[text.length - 1] ?? previous) : previous;
    }
  };
  visit(root);
  assert.deepEqual(problems, [], `${area}: no two text nodes may touch without a separator`);
}
